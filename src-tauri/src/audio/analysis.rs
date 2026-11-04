//! Turns raw samples into the values the visualizer draws: a log-spaced spectrum,
//! bass energy in a configurable band, overall level and kick onsets.
//!
//! Every value is normalized against a slowly decaying recent peak, so visuals look
//! similar at low and high playback volumes, with attack and release smoothing.

use realfft::{RealFftPlanner, RealToComplex};
use serde::Serialize;
use std::sync::Arc;

pub const FFT_SIZE: usize = 2048;
pub const BANDS: usize = 32;
const LOWEST_BAND_HZ: f32 = 30.0;
const HIGHEST_BAND_HZ: f32 = 16_000.0;

#[derive(Debug, Clone, Copy)]
pub struct AnalysisConfig {
    pub sample_rate: f32,
    pub bass_low_hz: f32,
    pub bass_high_hz: f32,
    /// Scales every value before clamping. 1.0 is neutral.
    pub sensitivity: f32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    /// Bass energy, 0 to 1, smoothed with a fast attack and slower release.
    pub bass: f32,
    /// 1 on a detected kick, decaying towards 0 between kicks.
    pub kick: f32,
    /// Broadband loudness, 0 to 1.
    pub level: f32,
    /// Log-spaced spectrum from 30 Hz to 16 kHz, each band 0 to 1.
    pub bands: Vec<f32>,
    /// False when the output is silent, so the UI can say so.
    pub active: bool,
}

/// Exponential smoothing with separate rates for rising and falling values.
fn smooth(current: f32, target: f32, attack: f32, release: f32) -> f32 {
    let rate = if target > current { attack } else { release };
    current + (target - current) * rate
}

/// Remembers a recent maximum and lets it fall slowly, as an automatic gain.
struct PeakTracker {
    peak: f32,
    floor: f32,
}

impl PeakTracker {
    fn new(floor: f32) -> Self {
        Self { peak: floor, floor }
    }

    fn normalize(&mut self, value: f32) -> f32 {
        self.peak = (self.peak * 0.995).max(value).max(self.floor);
        value / self.peak
    }
}

pub struct Analyzer {
    config: AnalysisConfig,
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    input: Vec<f32>,
    spectrum: Vec<realfft::num_complex::Complex<f32>>,
    scratch: Vec<realfft::num_complex::Complex<f32>>,
    band_edges: Vec<(usize, usize)>,
    spectrum_gain: PeakTracker,
    bass_gain: PeakTracker,
    level_gain: PeakTracker,
    bass_history: Vec<f32>,
    frames_since_kick: u32,
    out: Frame,
}

fn bin_for(hz: f32, sample_rate: f32) -> usize {
    ((hz / sample_rate) * FFT_SIZE as f32).round() as usize
}

impl Analyzer {
    pub fn new(config: AnalysisConfig) -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
        let window = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32).cos())
            .collect();
        let max_bin = FFT_SIZE / 2;
        let ratio = (HIGHEST_BAND_HZ / LOWEST_BAND_HZ).powf(1.0 / BANDS as f32);
        let band_edges = (0..BANDS)
            .map(|b| {
                let lo = LOWEST_BAND_HZ * ratio.powi(b as i32);
                let start = bin_for(lo, config.sample_rate).clamp(1, max_bin);
                let end = bin_for(lo * ratio, config.sample_rate).clamp(start + 1, max_bin + 1);
                (start, end)
            })
            .collect();
        Self {
            config,
            spectrum: fft.make_output_vec(),
            scratch: fft.make_scratch_vec(),
            input: vec![0.0; FFT_SIZE],
            fft,
            window,
            band_edges,
            // Floors only stop near-silence being amplified into noise. Real music
            // gives bin magnitudes around 0.001 to 0.05, so they sit below that.
            spectrum_gain: PeakTracker::new(0.0015),
            bass_gain: PeakTracker::new(0.001),
            level_gain: PeakTracker::new(0.003),
            bass_history: Vec::with_capacity(43),
            frames_since_kick: u32::MAX / 2,
            out: Frame { bass: 0.0, kick: 0.0, level: 0.0, bands: vec![0.0; BANDS], active: false },
        }
    }

    /// Analyzes the most recent `FFT_SIZE` mono samples. Call once per visual frame.
    pub fn process(&mut self, samples: &[f32]) -> &Frame {
        let start = samples.len().saturating_sub(FFT_SIZE);
        let recent = &samples[start..];
        let pad = FFT_SIZE - recent.len();
        for (i, slot) in self.input.iter_mut().enumerate() {
            *slot = if i < pad { 0.0 } else { recent[i - pad] * self.window[i] };
        }
        let rms = (recent.iter().map(|s| s * s).sum::<f32>() / recent.len().max(1) as f32).sqrt();
        let _ = self.fft.process_with_scratch(&mut self.input, &mut self.spectrum, &mut self.scratch);
        let magnitude = |bin: usize| self.spectrum[bin].norm() / FFT_SIZE as f32;
        let sensitivity = self.config.sensitivity;
        let silent = rms < 1e-4;

        // One gain for the whole spectrum keeps its shape. Music has far less energy
        // up high, so a gentle tilt keeps the treble visible.
        let mut means = [0.0f32; BANDS];
        for (b, &(lo, hi)) in self.band_edges.iter().enumerate() {
            let tilt = 1.0 + 3.0 * b as f32 / BANDS as f32;
            means[b] = tilt * (lo..hi).map(magnitude).sum::<f32>() / (hi - lo) as f32;
        }
        let loudest = means.iter().cloned().fold(0.0, f32::max);
        self.spectrum_gain.normalize(loudest);
        for (b, mean) in means.iter().enumerate() {
            let target = if silent { 0.0 } else { (mean / self.spectrum_gain.peak * sensitivity).sqrt().clamp(0.0, 1.0) };
            self.out.bands[b] = smooth(self.out.bands[b], target, 0.55, 0.12);
        }

        let max_bin = FFT_SIZE / 2;
        let lo = bin_for(self.config.bass_low_hz, self.config.sample_rate).clamp(1, max_bin);
        let hi = bin_for(self.config.bass_high_hz, self.config.sample_rate).clamp(lo + 1, max_bin + 1);
        let raw_bass = (lo..hi).map(magnitude).sum::<f32>() / (hi - lo) as f32;
        let bass = if silent { 0.0 } else { (self.bass_gain.normalize(raw_bass) * sensitivity).clamp(0.0, 1.0) };
        self.out.bass = smooth(self.out.bass, bass, 0.6, 0.08);

        // A kick is bass energy jumping well above its own recent average, with a
        // short refractory period so one drum hit can't trigger twice.
        let average = if self.bass_history.is_empty() {
            raw_bass
        } else {
            self.bass_history.iter().sum::<f32>() / self.bass_history.len() as f32
        };
        if self.bass_history.len() == 43 {
            self.bass_history.remove(0);
        }
        self.bass_history.push(raw_bass);
        self.frames_since_kick = self.frames_since_kick.saturating_add(1);
        let threshold = 1.45 / sensitivity.max(0.25);
        if !silent && raw_bass > average * threshold && raw_bass > self.bass_gain.peak * 0.3 && self.frames_since_kick > 7 {
            self.out.kick = 1.0;
            self.frames_since_kick = 0;
        } else {
            self.out.kick *= 0.86;
        }

        let level = if silent { 0.0 } else { (self.level_gain.normalize(rms) * sensitivity).clamp(0.0, 1.0) };
        self.out.level = smooth(self.out.level, level, 0.4, 0.06);
        self.out.active = !silent;
        &self.out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f32 = 48_000.0;

    fn config() -> AnalysisConfig {
        AnalysisConfig { sample_rate: RATE, bass_low_hz: 20.0, bass_high_hz: 150.0, sensitivity: 1.0 }
    }

    fn tone(hz: f32, amplitude: f32, offset: usize) -> Vec<f32> {
        (0..FFT_SIZE)
            .map(|i| amplitude * (2.0 * std::f32::consts::PI * hz * (i + offset) as f32 / RATE).sin())
            .collect()
    }

    fn run(analyzer: &mut Analyzer, signal: impl Fn(usize) -> Vec<f32>, frames: usize) -> Frame {
        for f in 0..frames {
            analyzer.process(&signal(f * 800));
        }
        analyzer.out.clone()
    }

    fn peak_band(frame: &Frame) -> usize {
        (0..BANDS).max_by(|a, b| frame.bands[*a].total_cmp(&frame.bands[*b])).unwrap()
    }

    #[test]
    fn silence_reads_as_inactive_zero() {
        let mut a = Analyzer::new(config());
        let f = run(&mut a, |_| vec![0.0; FFT_SIZE], 30);
        assert!(!f.active);
        assert!(f.bass < 0.01 && f.level < 0.01 && f.kick < 0.01);
    }

    #[test]
    fn the_spectrum_keeps_its_shape() {
        // With one tone, bands far from it must stay well below the peak.
        let mut a = Analyzer::new(config());
        let f = run(&mut a, |o| tone(1_000.0, 0.5, o), 30);
        let peak = peak_band(&f);
        assert!(f.bands[peak] > 0.8);
        assert!(f.bands[0] < 0.4 && f.bands[BANDS - 1] < 0.4, "{:?}", f.bands);
    }

    #[test]
    fn a_bass_tone_drives_bass_and_low_bands() {
        let mut a = Analyzer::new(config());
        let f = run(&mut a, |o| tone(60.0, 0.5, o), 30);
        assert!(f.active);
        assert!(f.bass > 0.7, "bass {}", f.bass);
        assert!(peak_band(&f) < 6, "peak band {}", peak_band(&f));
    }

    #[test]
    fn a_treble_tone_leaves_bass_low_but_lifts_high_bands() {
        let mut a = Analyzer::new(config());
        let f = run(&mut a, |o| tone(6_000.0, 0.5, o), 30);
        assert!(f.bass < 0.2, "bass {}", f.bass);
        assert!(peak_band(&f) > 20, "peak band {}", peak_band(&f));
        assert!(f.level > 0.5);
    }

    #[test]
    fn the_bass_range_is_configurable() {
        // 300 Hz is outside the default range but inside a wider one.
        let mut narrow = Analyzer::new(config());
        let mut wide = Analyzer::new(AnalysisConfig { bass_high_hz: 400.0, ..config() });
        let n = run(&mut narrow, |o| tone(300.0, 0.5, o), 20);
        let w = run(&mut wide, |o| tone(300.0, 0.5, o), 20);
        assert!(w.bass > n.bass + 0.3, "wide {} narrow {}", w.bass, n.bass);
    }

    #[test]
    fn kicks_are_detected_and_decay() {
        let mut a = Analyzer::new(config());
        // Quiet bass bed, then a loud burst: the burst must register as a kick.
        run(&mut a, |o| tone(55.0, 0.05, o), 40);
        let hit = a.process(&tone(55.0, 0.8, 0)).kick;
        assert_eq!(hit, 1.0);
        let after = run(&mut a, |o| tone(55.0, 0.05, o), 10).kick;
        assert!(after < 0.3, "kick {after}");
    }

    #[test]
    fn quiet_real_world_levels_still_register() {
        // Measured on real playback: bass bins near 0.003 must still read as bass.
        let mut a = Analyzer::new(config());
        let f = run(&mut a, |o| tone(70.0, 0.012, o), 30);
        assert!(f.bass > 0.6, "bass {}", f.bass);
    }

    #[test]
    fn steady_bass_is_not_a_stream_of_kicks() {
        let mut a = Analyzer::new(config());
        let mut kicks = 0;
        for f in 0..120 {
            if a.process(&tone(60.0, 0.5, f * 800)).kick == 1.0 {
                kicks += 1;
            }
        }
        assert!(kicks <= 1, "{kicks} kicks on a steady tone");
    }

    #[test]
    fn output_stays_in_range_for_extreme_input() {
        let mut a = Analyzer::new(AnalysisConfig { sensitivity: 3.0, ..config() });
        let f = run(&mut a, |o| tone(80.0, 50.0, o), 10);
        assert!(f.bands.iter().chain([f.bass, f.level, f.kick].iter()).all(|v| (0.0..=1.0).contains(v)));
        // Short input is padded rather than rejected.
        a.process(&[0.1; 10]);
    }
}
