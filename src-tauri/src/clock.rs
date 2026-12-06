//! UTC Unix timestamps in seconds; no external date/time library needed.
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) fn unix_timestamp() -> i64 {
    timestamp_at(SystemTime::now())
}

fn timestamp_at(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_secs()).unwrap_or(i64::MAX),
        Err(error) => {
            let duration = error.duration();
            // Floor negative fractional seconds, matching UTC Unix timestamps.
            let seconds = i64::try_from(duration.as_secs()).unwrap_or(i64::MAX);
            (-seconds).saturating_sub(i64::from(duration.subsec_nanos() != 0))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn timestamp_seconds_and_negative_fraction() {
        assert_eq!(timestamp_at(UNIX_EPOCH), 0);
        assert_eq!(timestamp_at(UNIX_EPOCH + Duration::from_millis(1999)), 1);
        assert_eq!(timestamp_at(UNIX_EPOCH - Duration::from_millis(1)), -1);
        assert_eq!(timestamp_at(UNIX_EPOCH - Duration::from_secs(2)), -2);
    }
}
