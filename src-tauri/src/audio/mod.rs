//! System audio for the AFTERGLOW visualizer.
//!
//! Windows audio output → WASAPI loopback → mono samples → FFT → bands and bass
//! → a ~60 Hz stream of frames to the overlay. Samples stay in a small ring buffer
//! in memory and are never written anywhere. Capture runs only while AFTERGLOW is
//! open and has asked for it.
//!
//! This captures the default output device, so other apps' audio is included.
//! Capturing only SIDEPLAY's process tree (process loopback) was tried. Windows
//! delivered packets for it, but every sample was zero while the WebView2 players
//! were audibly playing, so that option isn't offered.

pub mod analysis;

use crate::error::{AppError, AppResult};
use analysis::{AnalysisConfig, Analyzer, FFT_SIZE};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const SAMPLE_RATE: usize = 48_000;
const FRAME_INTERVAL: Duration = Duration::from_millis(16);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    pub bass_low_hz: u32,
    pub bass_high_hz: u32,
    pub sensitivity: f32,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatus {
    pub running: bool,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct AudioEngine {
    stop: Mutex<Option<Arc<AtomicBool>>>,
    status: Arc<Mutex<CaptureStatus>>,
}

impl AudioEngine {
    pub fn status(&self) -> CaptureStatus {
        self.status.lock().unwrap().clone()
    }

    /// Starts capture, replacing any capture already running.
    pub fn start(&self, request: CaptureRequest, frames: Channel<analysis::Frame>) -> AppResult<()> {
        self.stop();
        let stop = Arc::new(AtomicBool::new(false));
        *self.stop.lock().unwrap() = Some(stop.clone());
        *self.status.lock().unwrap() = CaptureStatus { running: true, error: None };
        let status = self.status.clone();
        std::thread::Builder::new()
            .name("sideplay-audio".into())
            .spawn(move || {
                let result = capture_loop(&request, &frames, &stop);
                let mut status = status.lock().unwrap();
                status.running = false;
                if let Err(e) = result {
                    log::warn!("audio capture stopped: {}", e.message);
                    status.error = Some(e.message);
                }
            })
            .map_err(|e| AppError::new("audio", format!("Couldn't start audio capture: {e}")))?;
        Ok(())
    }

    pub fn stop(&self) {
        if let Some(flag) = self.stop.lock().unwrap().take() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn audio_error(context: &str, e: impl std::fmt::Display) -> AppError {
    AppError::new("audio", format!("{context}: {e}"))
}

#[cfg(windows)]
fn capture_loop(request: &CaptureRequest, frames: &Channel<analysis::Frame>, stop: &AtomicBool) -> AppResult<()> {
    use wasapi::{DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

    if wasapi::initialize_mta().is_err() {
        return Err(AppError::new("audio", "Couldn't initialize Windows audio."));
    }
    let device = DeviceEnumerator::new()
        .and_then(|e| e.get_default_device(&Direction::Render))
        .map_err(|e| audio_error("No audio output device", e))?;
    let mut client = device.get_iaudioclient().map_err(|e| audio_error("Couldn't open the output device", e))?;
    let format = WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE, 2, None);
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 200_000 };
    // Capturing from a render device is what makes this a loopback stream.
    client
        .initialize_client(&format, &Direction::Capture, &mode)
        .map_err(|e| audio_error("Couldn't start loopback capture", e))?;
    let event = client.set_get_eventhandle().map_err(|e| audio_error("Couldn't start loopback capture", e))?;
    let capture = client.get_audiocaptureclient().map_err(|e| audio_error("Couldn't start loopback capture", e))?;
    client.start_stream().map_err(|e| audio_error("Couldn't start loopback capture", e))?;

    let mut analyzer = Analyzer::new(AnalysisConfig {
        sample_rate: SAMPLE_RATE as f32,
        bass_low_hz: request.bass_low_hz as f32,
        bass_high_hz: request.bass_high_hz as f32,
        sensitivity: request.sensitivity,
    });
    let mut ring: Vec<f32> = vec![0.0; FFT_SIZE];
    let mut bytes: Vec<u8> = Vec::new();
    let mut last_data = Instant::now();
    let mut last_frame = Instant::now();

    let result = loop {
        if stop.load(Ordering::SeqCst) {
            break Ok(());
        }
        let mut received = false;
        loop {
            match capture.get_next_packet_size() {
                Ok(Some(0)) | Ok(None) => break,
                Ok(Some(frames_available)) => {
                    bytes.resize(frames_available as usize * 8, 0);
                    let (read, info) = capture.read_from_device(&mut bytes).map_err(|e| audio_error("Audio capture failed", e))?;
                    let silent = info.flags.silent;
                    for frame in bytes[..read as usize * 8].chunks_exact(8) {
                        let left = f32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]);
                        let right = f32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
                        ring.push(if silent { 0.0 } else { (left + right) * 0.5 });
                    }
                    received = true;
                }
                Err(e) => break Err(audio_error("Audio capture failed", e))?,
            }
        }
        // Loopback delivers nothing while nothing plays. Feeding silence lets the
        // visuals settle rather than freeze on the last sound.
        if received {
            last_data = Instant::now();
        } else if last_data.elapsed() > Duration::from_millis(60) {
            let missing = (SAMPLE_RATE as f32 * last_frame.elapsed().as_secs_f32()) as usize;
            ring.extend(std::iter::repeat_n(0.0, missing.min(FFT_SIZE)));
        }
        if ring.len() > FFT_SIZE * 2 {
            ring.drain(..ring.len() - FFT_SIZE);
        }
        if last_frame.elapsed() >= FRAME_INTERVAL {
            last_frame = Instant::now();
            // The overlay closing ends the channel, which ends capture with it.
            if frames.send(analyzer.process(&ring).clone()).is_err() {
                break Ok(());
            }
        }
        // Wakes on new audio, or after a few milliseconds of silence. Loopback raises
        // no events while nothing plays, and frames must keep flowing regardless.
        let _ = event.wait_for_event(8);
    };
    let _ = client.stop_stream();
    result
}

#[cfg(not(windows))]
fn capture_loop(_: &CaptureRequest, _: &Channel<analysis::Frame>, _: &AtomicBool) -> AppResult<()> {
    Err(AppError::new("audio", "Audio capture is only available on Windows."))
}
