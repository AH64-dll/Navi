export function cancellationIssue(timeline) {
    if (timeline == null || Array.isArray(timeline) && timeline.length === 0) return null;
    if (!Array.isArray(timeline) || timeline.some(tier => !tier || typeof tier !== 'object')) return "The cancellation terms can't be read, so a refund isn't confirmed.";
    const tiers = timeline.map(tier => ({ at: cancellationDeadline(tier.before), amount: tier.refund_amount, currency: tier.currency }));
    if (tiers.some(tier => !Number.isFinite(tier.at) || typeof tier.amount !== 'string' || !/^\d+(?:\.\d+)?$/.test(tier.amount) || typeof tier.currency !== 'string' || !/^[A-Z]{3}$/.test(tier.currency))) return "The cancellation terms have a missing or invalid deadline, amount or currency, so a refund isn't confirmed.";
    if (new Set(tiers.map(tier => tier.currency)).size !== 1) return "The cancellation terms mix currencies, so a refund isn't confirmed.";
    const scale = Math.max(...tiers.map(tier => tier.amount.split('.')[1]?.length ?? 0));
    const ordered = tiers.map(tier => ({ ...tier, units: BigInt(tier.amount.replace('.', '')) * 10n ** BigInt(scale - (tier.amount.split('.')[1]?.length ?? 0)) })).sort((a, b) => a.at - b.at);
    for (let i = 1; i < ordered.length; i++) {
        const previous = ordered[i - 1], current = ordered[i];
        if (current.at === previous.at && current.units !== previous.units) return "The cancellation terms give different refunds for the same deadline, so a refund isn't confirmed.";
        if (current.units > previous.units) return "The cancellation terms raise the refund after an earlier deadline, so a refund isn't confirmed.";
    }
    return null;
}

export function cancellationDeadline(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return NaN;
    const at = Date.parse(value);
    const local = value.slice(0, 19).toUpperCase();
    const calendar = new Date(`${local}Z`);
    return Number.isFinite(at) && Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 19) === local ? at : NaN;
}

export function compareAmounts(a, b) {
    const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0);
    const units = amount => BigInt(amount.split('.')[0] + (amount.split('.')[1] ?? '').padEnd(scale, '0'));
    const x = units(a), y = units(b);
    return x < y ? -1 : x > y ? 1 : 0;
}
