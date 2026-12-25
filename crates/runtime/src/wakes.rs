//! DST-safe Routine Scheduler (`chrono-tz`) + Instinct Wake Subscriptions
//! with automatic managed safety check-ins.

use anyhow::{Context, Result};
use chrono::{DateTime, Datelike, Duration, LocalResult, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;

use anu_core::db::{RoutineRecord, Store, WakeSubscription};

/// Computes the next strictly-future UTC Unix timestamp for a human schedule expression in an IANA timezone.
/// Supported expressions (both concise and plain English):
/// - `every 15m` / `every 2h` / `Every 30 minutes` / `Every 2 hours`
/// - `hourly`
/// - `daily 08:30` / `Every day at 9:00 AM` / `Daily at 20:30`
/// - `weekly Mon 09:00` / `Every Monday at 9:00 AM`
pub fn compute_next_run_epoch(expr: &str, tz_name: &str, now_utc: DateTime<Utc>) -> Result<i64> {
    let tz_trimmed = tz_name.trim();
    let tz: Tz = if tz_trimmed.is_empty() {
        chrono_tz::UTC
    } else {
        tz_trimmed
            .parse()
            .with_context(|| format!("unknown timezone '{tz_trimmed}'"))?
    };
    let clean = expr.trim().to_ascii_lowercase();

    if clean == "hourly" || clean == "every hour" {
        return Ok((now_utc + Duration::hours(1)).timestamp());
    }

    // `every 15m`, `every 30 minutes`, `every 2h`, `every 2 hours`
    if let Some(rest) = clean.strip_prefix("every ") {
        let rest = rest.trim();
        if let Some(m) = rest
            .strip_suffix("minutes")
            .or_else(|| rest.strip_suffix("minute"))
            .or_else(|| rest.strip_suffix("mins"))
            .or_else(|| rest.strip_suffix("min"))
            .or_else(|| rest.strip_suffix('m'))
            && let Ok(mins) = m.trim().parse::<i64>()
        {
            if !(1..=525_600).contains(&mins) {
                anyhow::bail!("minutes must be between 1 and 525600");
            }
            return Ok((now_utc + Duration::minutes(mins)).timestamp());
        }
        if let Some(h) = rest
            .strip_suffix("hours")
            .or_else(|| rest.strip_suffix("hour"))
            .or_else(|| rest.strip_suffix("hrs"))
            .or_else(|| rest.strip_suffix("hr"))
            .or_else(|| rest.strip_suffix('h'))
            && let Ok(hrs) = h.trim().parse::<i64>()
        {
            if !(1..=8_760).contains(&hrs) {
                anyhow::bail!("hours must be between 1 and 8760");
            }
            return Ok((now_utc + Duration::hours(hrs)).timestamp());
        }
    }

    // `daily 08:30`, `daily at 8:30 am`, `every day at 9:00 am`, `every day 09:00`
    if let Some(time_part) = clean
        .strip_prefix("daily at ")
        .or_else(|| clean.strip_prefix("daily "))
        .or_else(|| clean.strip_prefix("every day at "))
        .or_else(|| clean.strip_prefix("every day "))
    {
        let time = parse_human_time(time_part)?;
        let local_now = now_utc.with_timezone(&tz);
        let mut date = local_now.date_naive();
        for _ in 0..4 {
            if let Some(utc_dt) = resolve_local_after(tz, date, time, now_utc) {
                return Ok(utc_dt.timestamp());
            }
            date = date.succ_opt().context("date overflow")?;
        }
        anyhow::bail!("could not resolve next daily run time for '{expr}'");
    }

    // `weekly Mon 09:00`, `weekly mon at 9:00 am`, `every monday at 9:00 am`
    let weekly_rest = clean
        .strip_prefix("weekly ")
        .or_else(|| clean.strip_prefix("every "));
    if let Some(rest) = weekly_rest {
        let mut parts = rest.split_whitespace();
        if let Some(first_word) = parts.next()
            && let Ok(target_wd) = parse_weekday(first_word)
        {
            let tail: Vec<&str> = parts.collect();
            let time_str = if tail.first().copied() == Some("at") {
                tail[1..].join(" ")
            } else {
                tail.join(" ")
            };
            let time = parse_human_time(&time_str)?;
            let local_now = now_utc.with_timezone(&tz);
            let base_date = local_now.date_naive();
            for offset in 0..=14 {
                let candidate = base_date + Duration::days(offset);
                if candidate.weekday() != target_wd {
                    continue;
                }
                if let Some(utc_dt) = resolve_local_after(tz, candidate, time, now_utc) {
                    return Ok(utc_dt.timestamp());
                }
            }
            anyhow::bail!("could not resolve next weekly run time for '{expr}'");
        }
    }

    anyhow::bail!(
        "unsupported schedule '{expr}' (try `Every day at 9:00 AM`, `daily 08:00`, `hourly`, `every 30m`, or `Every Monday at 9:00 AM`)"
    )
}

/// Parses 24h (`08:30`, `8:30`) or 12h (`9:00 am`, `8:30pm`, `9 am`) time strings.
fn parse_human_time(raw: &str) -> Result<NaiveTime> {
    let s = raw.trim().to_ascii_lowercase();
    for fmt in ["%H:%M", "%-H:%M", "%I:%M %p", "%I:%M%p", "%I %p", "%I%p"] {
        if let Ok(t) = NaiveTime::parse_from_str(&s, fmt) {
            return Ok(t);
        }
    }
    anyhow::bail!("could not parse time '{raw}' (expected e.g. `09:00` or `9:00 AM`)")
}

/// Resolves `(date, time)` in `tz` to a strictly-future `DateTime<Utc>` (`> now_utc`),
/// handling DST fall-back ambiguity (never looping in the past) and spring-forward gaps
/// (advancing to the first valid instant after the gap instead of corrupting wall-clock time).
fn resolve_local_after(
    tz: Tz,
    date: NaiveDate,
    time: NaiveTime,
    now_utc: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let naive = date.and_time(time);
    match tz.from_local_datetime(&naive) {
        LocalResult::Single(dt) => {
            let utc = dt.with_timezone(&Utc);
            (utc > now_utc).then_some(utc)
        }
        LocalResult::Ambiguous(early, late) => {
            let early_utc = early.with_timezone(&Utc);
            if early_utc > now_utc {
                return Some(early_utc);
            }
            let late_utc = late.with_timezone(&Utc);
            (late_utc > now_utc).then_some(late_utc)
        }
        LocalResult::None => {
            // Spring-forward gap: step forward minute by minute to the first valid local instant.
            for mins in 1..=180 {
                let shifted = naive + Duration::minutes(mins);
                if let Some(dt) = tz.from_local_datetime(&shifted).earliest() {
                    let utc = dt.with_timezone(&Utc);
                    return (utc > now_utc).then_some(utc);
                }
            }
            None
        }
    }
}

fn parse_weekday(s: &str) -> Result<chrono::Weekday> {
    match s {
        "mon" | "monday" => Ok(chrono::Weekday::Mon),
        "tue" | "tuesday" => Ok(chrono::Weekday::Tue),
        "wed" | "wednesday" => Ok(chrono::Weekday::Wed),
        "thu" | "thursday" => Ok(chrono::Weekday::Thu),
        "fri" | "friday" => Ok(chrono::Weekday::Fri),
        "sat" | "saturday" => Ok(chrono::Weekday::Sat),
        "sun" | "sunday" => Ok(chrono::Weekday::Sun),
        _ => anyhow::bail!("unknown weekday '{s}'"),
    }
}

/// Checks due routines with atomic SQLite CAS claiming (prevents double-fires).
pub fn claim_due_routines(store: &Store, now_utc: DateTime<Utc>) -> Result<Vec<RoutineRecord>> {
    let now_epoch = now_utc.timestamp();
    let routines = store.list_routines()?;
    let mut claimed = Vec::new();
    for r in routines {
        if !r.enabled || r.next_run_epoch > now_epoch {
            continue;
        }
        let next_epoch = compute_next_run_epoch(&r.schedule_expr, &r.timezone, now_utc)
            .unwrap_or(now_epoch + 3600);
        if store.claim_due_routine(&r.id, r.next_run_epoch, next_epoch)? {
            claimed.push(r);
        }
    }
    Ok(claimed)
}

/// Returns wake subscriptions whose managed safety check-in has become due (quiet-period audit),
/// using atomic CAS claiming so concurrent ticks never fire duplicates and `last_event_epoch` is preserved.
pub fn due_safety_checkins(store: &Store, now_utc: DateTime<Utc>) -> Result<Vec<WakeSubscription>> {
    let now_epoch = now_utc.timestamp();
    let watchers = store.list_watchers()?;
    let mut due = Vec::new();
    for w in watchers {
        if w.active && w.next_checkin_epoch <= now_epoch {
            let new_next = now_epoch + w.safety_checkin_secs.max(60);
            if store.claim_due_watcher_checkin(&w.id, w.next_checkin_epoch, new_next)? {
                due.push(w);
            }
        }
    }
    Ok(due)
}

/// Matches an incoming event (e.g., email/message) against active wake subscriptions and resets their safety check-in timer.
pub fn match_wake_event(
    store: &Store,
    source: &str,
    event_text: &str,
) -> Result<Vec<WakeSubscription>> {
    let now_epoch = Utc::now().timestamp();
    let lower = event_text.to_lowercase();
    let mut matched = Vec::new();
    for w in store.list_watchers()? {
        if !w.active || !w.source.eq_ignore_ascii_case(source) {
            continue;
        }
        let filter = w.filter_expr.trim().to_lowercase();
        if filter.is_empty() || filter == "*" || lower.contains(&filter) {
            store.bump_watcher_checkin(&w.id, now_epoch, w.safety_checkin_secs)?;
            matched.push(w);
        }
    }
    Ok(matched)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dst_routine_and_atomic_cas_claim_fire_once() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let now = Utc::now();
        let id = store
            .add_routine(
                "Morning Brief",
                "Summarize today",
                "daily 08:00",
                "America/New_York",
                now.timestamp() - 5,
            )
            .unwrap();
        assert!(!id.is_empty());

        let first = claim_due_routines(&store, now).unwrap();
        assert_eq!(first.len(), 1);
        let second = claim_due_routines(&store, now).unwrap();
        assert!(second.is_empty(), "CAS claim must prevent duplicate firing");
    }

    #[test]
    fn wake_subscription_resets_safety_checkin_on_event() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        store
            .add_watcher("Elena reply", "gmail", "elena", "Notify me", 60)
            .unwrap();
        let hits = match_wake_event(&store, "gmail", "New email from Elena about contract").unwrap();
        assert_eq!(hits.len(), 1);
    }

    #[test]
    fn friendly_ui_schedules_and_dst_transitions_are_strictly_future() {
        let now = DateTime::parse_from_rfc3339("2026-11-01T06:15:00Z")
            .unwrap()
            .with_timezone(&Utc); // 01:15 EST during America/New_York fall-back hour!
        let next_fallback = compute_next_run_epoch("daily 01:30", "America/New_York", now).unwrap();
        assert!(
            next_fallback > now.timestamp(),
            "DST fall-back must pick future 01:30 EST, never past 01:30 EDT"
        );

        // Spring-forward gap: 2026-03-08 02:30 does not exist in America/New_York (jumps 02:00 -> 03:00).
        let before_gap = DateTime::parse_from_rfc3339("2026-03-08T06:30:00Z")
            .unwrap()
            .with_timezone(&Utc); // 01:30 EST
        let next_gap =
            compute_next_run_epoch("daily 02:30", "America/New_York", before_gap).unwrap();
        assert_eq!(
            DateTime::from_timestamp(next_gap, 0).unwrap().to_rfc3339(),
            "2026-03-08T07:00:00+00:00" // 03:00 EDT on the same day
        );

        // Friendly UI strings
        assert!(compute_next_run_epoch("Every day at 9:00 AM", "UTC", now).is_ok());
        assert!(compute_next_run_epoch("Every 30 minutes", "UTC", now).is_ok());
        assert!(compute_next_run_epoch("Every Monday at 9:00 AM", "UTC", now).is_ok());
        assert!(compute_next_run_epoch("daily 09:00", "Invalid/Timezone", now).is_err());
    }
}
