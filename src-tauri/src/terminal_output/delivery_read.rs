use super::*;

impl DeliveryState {
    pub(in crate::terminal_output) fn matches_next_delivery(
        &self,
        envelope_id: u64,
        seq_start: u64,
    ) -> bool {
        // 동결 전에는 observed_seq가 대기열 전체의 끝을 가리킨다.
        // 확인과 복구는 모두 첫 미전달 delta의 시작점을 사용한다.
        let next_seq = self
            .pending
            .front()
            .map_or(self.observed_seq, |(delta, _)| delta.seq_start);
        self.next_envelope_id.checked_add(1) == Some(envelope_id) && next_seq == seq_start
    }
}

impl DesktopOutputDelivery {
    /// Read an announced envelope without consuming repair budget or extending
    /// its lifetime. Receipt/retirement may make the hint stale.
    pub fn read_announced_envelope(
        &self,
        identity: &TerminalOutputEnvelopeIdentity,
        seq_start: u64,
        seq_end: u64,
    ) -> Result<Option<TerminalOutputDeltaEnvelopeV3>, String> {
        let state = self.inner.state.lock_or_err()?;
        if state.closed || !current_lease(&state, self.inner.generation, identity) {
            return Ok(None);
        }
        Ok(state
            .in_flight
            .as_ref()
            .filter(|entry| {
                entry.identity() == *identity
                    && entry.envelope.seq_start == seq_start
                    && entry.envelope.seq_end == seq_end
            })
            .map(|entry| entry.envelope.clone()))
    }

    /// Return the immutable in-flight v3 envelope without emitting another
    /// event. A repair never creates a second in-flight slot or advances ids.
    pub fn repair_envelope(
        &self,
        identity: &TerminalOutputEnvelopeIdentity,
        expected_seq_start: u64,
    ) -> Result<TerminalOutputEnvelopeRepairResponse, String> {
        let mut state = self.inner.state.lock_or_err()?;
        if state.closed || !current_lease(&state, self.inner.generation, identity) {
            return Ok(repair_response(
                TerminalOutputEnvelopeRepairStatus::Stale,
                None,
            ));
        }
        if let Some(last) = state.last_receipt.as_ref() {
            if last.identity == *identity {
                return Ok(repair_response(
                    TerminalOutputEnvelopeRepairStatus::AlreadyReceipted,
                    None,
                ));
            }
            // 비동기 복구가 제어 게이트에 들어오기 전에 후속 receipt까지 끝날 수 있다.
            // 진행 사실만 알린다. 이전 봉투 원본과 후속 처리는 요청자가 검증한다.
            if last.terminal_error.is_none()
                && last.identity.generation == identity.generation
                && last.identity.lease_token == identity.lease_token
                && last.identity.envelope_id > identity.envelope_id
                && last.seq_end > expected_seq_start
            {
                return Ok(repair_response(
                    TerminalOutputEnvelopeRepairStatus::ReceiptAdvanced,
                    None,
                ));
            }
        }
        let Some(in_flight) = state.in_flight.as_mut() else {
            let expected_next =
                state.matches_next_delivery(identity.envelope_id, expected_seq_start);
            return Ok(repair_response(
                if expected_next {
                    TerminalOutputEnvelopeRepairStatus::Idle
                } else {
                    TerminalOutputEnvelopeRepairStatus::Stale
                },
                None,
            ));
        };
        let expected_identity = in_flight.identity();
        if expected_identity != *identity || in_flight.envelope.seq_start != expected_seq_start {
            return Ok(repair_response(
                TerminalOutputEnvelopeRepairStatus::Mismatch,
                None,
            ));
        }
        if Instant::now() < in_flight.repair_not_before {
            return Ok(repair_response(
                TerminalOutputEnvelopeRepairStatus::EventPending,
                None,
            ));
        }
        if in_flight.repair_attempts >= TERMINAL_OUTPUT_ENVELOPE_REPAIR_MAX_ATTEMPTS {
            return Ok(repair_response(
                TerminalOutputEnvelopeRepairStatus::Exhausted,
                None,
            ));
        }
        in_flight.repair_attempts += 1;
        let envelope = in_flight.envelope.clone();
        self.inner.changed.notify_all();
        Ok(repair_response(
            TerminalOutputEnvelopeRepairStatus::Exact,
            Some(envelope),
        ))
    }
}
