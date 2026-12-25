//! One-shot, bounded browser handoff. An idle wait is interrupted by a ready
//! ticket or Stop, rather than polling every 350 ms. No new action permissions.
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

const MAX_PENDING: usize = 16;
const HOLD_MS: u64 = 1100;
const ACTIVE_AGE: Duration = Duration::from_secs(3);
const TICKET_AGE: Duration = Duration::from_secs(5);
const REPLY_WAIT: Duration = Duration::from_millis(5500);
#[derive(Default)]
struct Inbox {
    last_seen: Option<Instant>,
    order: VecDeque<String>,
    pending: HashMap<String, Pending>,
    holding: bool,
    epoch: u64,
}
struct Pending {
    generation: u64,
    until: Instant,
    frame: Option<Value>, // Taken once; never retry an ambiguous dispatch.
    reply: Option<Value>,
}
#[derive(Default)]
pub struct BrowserQueue {
    state: Mutex<Inbox>,
    changed: Condvar,
}

impl BrowserQueue {
    pub fn cancel(&self) {
        let mut q = self.state.lock().unwrap();
        q.epoch = q.epoch.wrapping_add(1);
        q.order.clear();
        q.pending.clear();
        self.changed.notify_all();
    }

    pub fn action(
        &self,
        action: Value,
        generation: &AtomicU64,
        expected: u64,
    ) -> crate::Result<Value> {
        let mut q = self.state.lock().unwrap();
        if generation.load(Ordering::SeqCst) != expected {
            return Err("Command stopped before browser dispatch".into());
        }
        if !q.last_seen.is_some_and(|t| t.elapsed() < ACTIVE_AGE) {
            return Err("Connect the browser extension first".into());
        }
        if q.pending.len() >= MAX_PENDING {
            return Err("Browser queue is full; action was not dispatched".into());
        }
        let ticket = crate::id();
        let frame = json!({"ticket":ticket,"expires":crate::now()+5000,"action":action});
        q.order.push_back(ticket.clone());
        q.pending.insert(
            ticket.clone(),
            Pending {
                generation: expected,
                until: Instant::now() + TICKET_AGE,
                frame: Some(frame),
                reply: None,
            },
        );
        self.changed.notify_all();
        let (mut q, _) = self
            .changed
            .wait_timeout_while(q, REPLY_WAIT, |q| {
                generation.load(Ordering::SeqCst) == expected
                    && q.pending.get(&ticket).is_some_and(|p| p.reply.is_none())
            })
            .unwrap();
        q.order.retain(|t| t != &ticket);
        let entry = q.pending.remove(&ticket);
        if generation.load(Ordering::SeqCst) == expected
            && let Some(reply) = entry.and_then(|p| p.reply)
        {
            return Ok(reply);
        }
        Err("Browser result unknown or stopped; the action was not retried".into())
    }

    pub fn sync(&self, reply: Option<&Value>, wait_ms: u64, generation: &AtomicU64) -> Value {
        let mut q = self.state.lock().unwrap();
        q.last_seen = Some(Instant::now());
        if let Some(reply) = reply
            && let Some(ticket) = reply.get("ticket").and_then(Value::as_str)
            && let Some(p) = q.pending.get_mut(ticket)
            && p.generation == generation.load(Ordering::SeqCst)
            && p.frame.is_none()
            && p.reply.is_none()
        {
            p.reply = Some(reply.clone());
            self.changed.notify_all();
        }
        if q.holding {
            return Value::Null;
        }
        let epoch = q.epoch;
        if q.order.is_empty() && wait_ms != 0 {
            q.holding = true;
            let (s, _) = self
                .changed
                .wait_timeout_while(q, Duration::from_millis(wait_ms.min(HOLD_MS)), |s| {
                    s.order.is_empty() && s.epoch == epoch
                })
                .unwrap();
            q = s;
            q.holding = false;
        }
        if epoch != q.epoch {
            return Value::Null;
        }
        while let Some(id) = q.order.pop_front() {
            if let Some(p) = q.pending.get_mut(&id)
                && p.until > Instant::now()
                && p.generation == generation.load(Ordering::SeqCst)
                && let Some(frame) = p.frame.take()
            {
                return frame;
            }
        }
        Value::Null
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, mpsc};
    use std::thread;
    #[test]
    fn signed_off_or_old_generation_cannot_enqueue() {
        let q = BrowserQueue::default();
        let g = AtomicU64::new(1);
        assert!(q.action(json!({}), &g, 1).unwrap_err().contains("Connect"));
        q.sync(None, 0, &g);
        assert!(q.action(json!({}), &g, 0).unwrap_err().contains("stopped"));
        assert_eq!(q.sync(None, 0, &g), Value::Null);
    }
    #[test]
    fn ticket_delivered_once_and_only_own_reply_completes_it() {
        let q = Arc::new(BrowserQueue::default());
        let g = Arc::new(AtomicU64::new(2));
        q.sync(None, 0, &g);
        let (tx, rx) = mpsc::channel();
        let (q2, g2) = (q.clone(), g.clone());
        let h = thread::spawn(move || tx.send(q2.action(json!({"type":"test"}), &g2, 2)).unwrap());
        let frame = q.sync(None, HOLD_MS, &g);
        assert_eq!(frame["action"]["type"], "test");
        assert_eq!(
            q.sync(Some(&json!({"ticket":"unregistered","ok":true})), 0, &g),
            Value::Null
        );
        assert!(rx.try_recv().is_err());
        assert_eq!(
            q.sync(Some(&json!({"ticket":frame["ticket"],"ok":true})), 0, &g),
            Value::Null
        );
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap().unwrap()["ok"],
            true
        );
        h.join().unwrap();
    }
    #[test]
    fn stop_discards_unconsumed_work_and_wakes_sender() {
        let q = Arc::new(BrowserQueue::default());
        let g = Arc::new(AtomicU64::new(0));
        q.sync(None, 0, &g);
        let (q2, g2) = (q.clone(), g.clone());
        let h = thread::spawn(move || q2.action(json!({"type":"test"}), &g2, 0));
        let s = q.state.lock().unwrap();
        let (s, _) = q
            .changed
            .wait_timeout_while(s, Duration::from_secs(3), |s| s.order.is_empty())
            .unwrap();
        assert_eq!(s.order.len(), 1);
        drop(s);
        g.fetch_add(1, Ordering::SeqCst);
        q.cancel();
        assert!(h.join().unwrap().is_err());
        assert_eq!(q.sync(None, 0, &g), Value::Null);
    }
    #[test]
    fn idle_deadline_and_stale_result() {
        let q = BrowserQueue::default();
        let g = AtomicU64::new(0);
        assert_eq!(q.sync(None, 1, &g), Value::Null);
        q.cancel();
        assert_eq!(
            q.sync(Some(&json!({"ticket":"old","ok":true})), 0, &g),
            Value::Null
        );
        assert!(q.state.lock().unwrap().pending.is_empty());
    }
}
