/// available_mib is the shared VM budget including memory already held by this guest.
/// Host available RAM alone must not be used as the total budget.
pub fn decide(
    available_mib: u64,
    guest_mib: u64,
    ceiling_mib: u64,
    healthy_secs: u64,
    pressure: bool,
    pending: bool,
) -> (u64, u32, bool) {
    const MIN_MIB: u64 = 8192;
    const STEP_MIB: u64 = 1024;
    const RESERVE_MIB: u64 = 4096;
    if ceiling_mib < MIN_MIB {
        return (guest_mib, 50, false);
    }
    if pending {
        return (guest_mib, 50, false);
    }
    let cap = ceiling_mib.max(MIN_MIB);
    let mut ram = guest_mib.clamp(MIN_MIB, cap);
    if pressure {
        ram = ram.saturating_sub(STEP_MIB).max(MIN_MIB);
    } else if healthy_secs >= 30
        && available_mib >= ram.saturating_add(STEP_MIB).saturating_add(RESERVE_MIB)
    {
        ram = ram.saturating_add(STEP_MIB).min(cap);
    }
    let reserve_ok = available_mib.saturating_sub(ram) >= RESERVE_MIB;
    let admit = !pending && !pressure && reserve_ok;
    let cpu_weight = if pressure { 50 } else { 100 };
    (ram, cpu_weight, admit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shrinks_on_pressure() {
        assert_eq!(
            decide(20_000, 12_288, 16_384, 60, true, false),
            (11_264, 50, false)
        );
    }

    #[test]
    fn grows_after_thirty_healthy_seconds() {
        assert_eq!(
            decide(30_000, 12_288, 16_384, 30, false, false),
            (13_312, 100, true)
        );
    }

    #[test]
    fn bounds_reserve_and_pending() {
        assert_eq!(
            decide(20_000, 8_192, 16_384, 60, true, false),
            (8_192, 50, false)
        );
        assert_eq!(
            decide(30_000, 16_384, 16_384, 60, false, false),
            (16_384, 100, true)
        );
        assert_eq!(
            decide(20_000, 8_192, 16_384, 10, false, true),
            (8_192, 50, false)
        );
        assert_eq!(
            decide(12_287, 8_192, 16_384, 10, false, false),
            (8_192, 100, false)
        );
        assert_eq!(
            decide(12_288, 8_192, 16_384, 10, false, false),
            (8_192, 100, true)
        );
    }
}
