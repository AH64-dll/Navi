import { useState } from 'react';
import { FileButton, useFileContext, useWakeAgent, type ButtonState } from '@instinct/files';
import type { HotelRate } from './hotel-model';
export type HotelRequestState = 'idle' | 'sending' | 'sent';
export function useHotelRequest() {
    const { isOwnerUser } = useFileContext();
    const wake = useWakeAgent();
    const [requested, setRequested] = useState<HotelRate>();
    const [sent, setSent] = useState<Set<string>>(() => new Set());
    async function send(rate: HotelRate) {
        setRequested(rate);
        const reply = await wake.wakeAgent({
            content: {
                intent: 'prepare_hotel_checkout',
                option: rate.number,
                property_id: rate.propertyId,
                source_id: rate.source.id,
                rate_id: rate.source.rate_id,
                source_file: rate.source.file,
                room: rate.roomName,
                amount: rate.amount,
                currency: rate.currency,
                stay: rate.stay,
                instruction:
                    'The owner tapped Book this room: book this exact selection at the amount shown, as Book in the hotels skill says. Nothing is charged until they approve that amount in Link.',
            },
        });
        if (reply.status === 'accepted')
            setSent((previous) => new Set([...previous, rate.source.rate_id]));
    }
    async function retry() {
        const rate = requested!;
        const reply = await wake.retry();
        if (reply.status === 'accepted')
            setSent((previous) => new Set([...previous, rate.source.rate_id]));
    }
    return {
        available: isOwnerUser,
        send,
        state: (rate: HotelRate): HotelRequestState => sent.has(rate.source.rate_id) ? 'sent' : wake.busy && requested?.source.rate_id === rate.source.rate_id ? 'sending' : 'idle',
        isPending: (rate: HotelRate) => wake.busy || wake.canRetry || sent.has(rate.source.rate_id),
        requested,
        // The Book this room button already says Sending… and Sent to Instinct, so only a failure needs a visible line.
        failed: !['idle', 'sending', 'accepted'].includes(wake.status),
        message: wake.message,
        canRetry: wake.canRetry,
        retryDisabled: wake.busy || wake.retryAfterMs > 0,
        retry,
    };
}
export type HotelRequest = ReturnType<typeof useHotelRequest>;
// Like a shopping File's buy button, Book this room says Sending… and then Sent to Instinct.
const iconProps = { width: 16, height: 16, viewBox: '0 0 24 24', 'aria-hidden': true } as const;
const checkoutStates = {
    idle: { icon: <svg {...iconProps} fill="currentColor"><path d="M20.5 12c0-2.23-.81-3.94-2.21-5.11C16.87 5.71 14.74 5 12 5s-4.87.71-6.29 1.89C4.31 8.06 3.5 9.77 3.5 12c0 .48.18 1.22.42 1.97.23.71.47 1.32.54 1.48l.05.13.04.12c.16.53.33 1.7-.45 3.26.36-.02.71-.09 1.04-.21.34-.12.63-.26.83-.38l.29-.18c.31-.22.72-.25 1.06-.07C8.65 18.81 10.3 19 12 19c2.74 0 4.87-.71 6.29-1.89 1.4-1.17 2.21-2.88 2.21-5.11Zm2 0c0 2.77-1.03 5.06-2.93 6.64C17.69 20.21 15.06 21 12 21c-1.62 0-3.44-.15-5.08-.86-.28.15-.67.34-1.12.5-.96.33-2.34.56-3.73-.09a1 1 0 0 1-.37-1.51c.69-.91.91-1.61.97-2.06.06-.46-.03-.71-.04-.71l-.02-.05c-.07-.19-.34-.85-.6-1.64C1.77 13.82 1.5 12.82 1.5 12c0-2.77 1.03-5.06 2.93-6.64C6.31 3.79 8.94 3 12 3s5.69.79 7.57 2.36C21.47 6.94 22.5 9.23 22.5 12Z" /></svg>, label: 'Book this room', variant: 'active' },
    sending: { icon: <svg {...iconProps} className="file-spin" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>, label: 'Sending…', variant: 'disabled' },
    sent: { icon: <svg {...iconProps} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>, label: 'Sent to Instinct', variant: 'disabled' },
} satisfies Record<HotelRequestState, ButtonState>;
export function BookButton({ rate, request }: { rate: HotelRate; request: HotelRequest }) {
    const state = request.state(rate);
    return <><FileButton className="hotel-checkout" variant="primary" pill disabled={request.isPending(rate) || rate.quantity === 0} onClick={() => void request.send(rate)} states={checkoutStates} state={state} /><p className="file-visually-hidden" role="status">{state === 'sent' ? 'Sent to Instinct' : ''}</p></>;
}
export function HotelRequestStatus({ request }: { request: HotelRequest }) {
    const rate = request.requested;
    if (!rate || !request.failed) return null;
    return (
        <div className="hotel-action-status" role="status">
            <strong>
                {rate.name} · {rate.roomName}
            </strong>
            <p>{request.message}</p>
            {request.canRetry && (
                <FileButton disabled={request.retryDisabled} onClick={() => void request.retry()}>
                    Retry this request
                </FileButton>
            )}
        </div>
    );
}
