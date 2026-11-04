use log::{Level, LevelFilter, Log, Metadata, Record};
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// A small file logger for troubleshooting, overwritten at each launch so it
/// can't grow. Tokens and request URLs are never passed to the log.
struct FileLogger(Mutex<File>);

impl Log for FileLogger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        metadata.level() <= Level::Info && metadata.target().starts_with("sideplay")
    }

    fn log(&self, record: &Record) {
        if self.enabled(record.metadata()) {
            let seconds = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
            let _ = writeln!(self.0.lock().unwrap(), "{seconds} {} {}", record.level(), record.args());
        }
    }

    fn flush(&self) {}
}

pub fn init(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    if let Ok(file) = File::create(dir.join("sideplay.log")) {
        if log::set_boxed_logger(Box::new(FileLogger(Mutex::new(file)))).is_ok() {
            log::set_max_level(LevelFilter::Info);
        }
    }
}
