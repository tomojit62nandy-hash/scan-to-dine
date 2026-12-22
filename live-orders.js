function refreshEveryFourSeconds(refresh) {
  async function tick() {
    try {
      if (await refresh() === false) return;
    } catch {
      // Keep the last successful view and try again after a temporary connection failure.
    }
    setTimeout(tick, 4000);
  }
  setTimeout(tick, 4000);
}

const kitchen = document.querySelector('[data-kitchen-orders]');
if (kitchen) {
  const message = document.querySelector('[data-live-message]');
  refreshEveryFourSeconds(async () => {
    try {
      const response = await fetch('/kitchen/orders', {signal: AbortSignal.timeout(10000)});
      if (response.status === 401) {
        window.location.assign('/kitchen/login');
        return false;
      }
      if (!response.ok) throw new Error('Kitchen queue unavailable');

      const fragment = document.createElement('template');
      fragment.innerHTML = await response.text();
      const current = new Map([...kitchen.children].map(card => [card.dataset.kitchenCard, card]));
      for (const card of [...fragment.content.children]) {
        const previous = current.get(card.dataset.kitchenCard);
        current.delete(card.dataset.kitchenCard);
        if (!previous) kitchen.append(card);
        else if (previous.innerHTML !== card.innerHTML) {
          const oldEstimate = previous.querySelector('input[name="minutes"]');
          const newEstimate = card.querySelector('input[name="minutes"]');
          const focused = oldEstimate && document.activeElement === oldEstimate;
          if (oldEstimate && newEstimate) newEstimate.value = oldEstimate.value;
          previous.replaceWith(card);
          if (focused && newEstimate) newEstimate.focus();
        }
      }
      for (const stale of current.values()) stale.remove();
      if (message.textContent) message.textContent = '';
    } catch {
      const warning = 'Live updates are temporarily unavailable. Retrying…';
      if (message.textContent !== warning) message.textContent = warning;
    }
  });
}

const guest = document.querySelector('[data-guest-updates]');
if (guest) {
  const orders = new Map([...document.querySelectorAll('[data-live-order]')].map(order => [order.dataset.liveOrder, order]));
  const staffCall = guest.querySelector('[data-staff-call]');
  const requestButtons = [...(staffCall?.querySelectorAll('button[name="requestType"]') || [])];
  const confirmation = staffCall?.querySelector('[data-staff-confirmation]');
  const callError = staffCall?.querySelector('[data-staff-error]');
  const pendingRequests = new Set();
  let callVersion = 0;

  staffCall?.addEventListener('submit', async event => {
    event.preventDefault();
    const callButton = event.submitter;
    if (!(callButton instanceof HTMLButtonElement) || callButton.disabled) return;
    pendingRequests.add(callButton.value);
    callVersion++;
    callButton.disabled = true;
    callError.hidden = true;
    try {
      const response = await fetch(staffCall.action, {
        method: 'POST', body: new URLSearchParams({requestType:callButton.value}),
        headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(10000),
      });
      if (response.status !== 204) throw new Error('Staff call failed');
      confirmation.hidden = false;
    } catch {
      callError.hidden = false;
      callButton.disabled = false;
    } finally {
      pendingRequests.delete(callButton.value);
      callVersion++;
    }
  });

  if (orders.size) {
    refreshEveryFourSeconds(async () => {
      const version = callVersion;
      const response = await fetch(guest.dataset.guestUpdates, {signal: AbortSignal.timeout(10000)});
      if (response.status === 404) return false;
      if (!response.ok) return;

      for (const progress of await response.json()) {
        const order = orders.get(progress.id);
        if (!order) continue;
        const status = order.querySelector('[data-order-status]');
        const time = order.querySelector('[data-ready-time]');
        if (status.textContent !== progress.status) status.textContent = progress.status;
        if (time.dateTime !== progress.readyAt || time.textContent !== progress.readyTime) {
          time.dateTime = progress.readyAt;
          time.textContent = progress.readyTime;
        }
        order.querySelector('[data-ready-line]').hidden = !progress.readyAt;
        const feedback = order.querySelector('[data-feedback-action]');
        const submitted = order.querySelector('[data-feedback-sent]');
        if (feedback) feedback.hidden = !progress.canLeaveFeedback;
        if (submitted) submitted.hidden = !progress.feedbackSent;
        const payment = order.querySelector('[data-payment-record]');
        if (payment && progress.payment) {
          const state = payment.querySelector('[data-payment-status]');
          if (state.textContent !== progress.payment.status) state.textContent = progress.payment.status;
          if (progress.payment.paidAt && payment.querySelector('[data-payment-details]').hidden) {
            payment.querySelector('[data-payment-method]').textContent = progress.payment.method;
            payment.querySelector('[data-payment-amount]').textContent = progress.payment.amount;
            const receivedAt = payment.querySelector('[data-payment-time]');
            receivedAt.dateTime = progress.payment.paidAt;
            receivedAt.textContent = progress.payment.time;
            payment.querySelector('[data-payment-details]').hidden = false;
            order.querySelector('[data-payment-pending]').hidden = true;
          }
        }
        if (staffCall && !pendingRequests.size && version === callVersion) {
          staffCall.hidden = !progress.availableRequests.length;
          confirmation.hidden = !progress.requestTypes.length;
          for (const button of requestButtons) {
            button.hidden = !progress.availableRequests.includes(button.value);
            button.disabled = progress.requestTypes.includes(button.value);
          }
          if (progress.requestTypes.length) callError.hidden = true;
        }
      }
    });
  }
}

const settlement = document.querySelector('[data-settlement]');
if (settlement) {
  const billUrl = new URL(settlement.dataset.reopenUrl, window.location.href);
  const confirm = settlement.querySelector('button');
  const options = settlement.querySelector('fieldset');
  const error = settlement.querySelector('[data-settlement-error]');
  const reopen = settlement.querySelector('[data-settlement-reopen]');

  function openBill() {
    if (billUrl.pathname === window.location.pathname && billUrl.search === window.location.search) {
      window.location.reload();
    } else {
      window.location.replace(billUrl.href);
    }
  }

  reopen.querySelector('a').addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openBill();
  });

  settlement.addEventListener('submit', async event => {
    event.preventDefault();
    if (confirm.disabled) return;
    const body = new URLSearchParams(new FormData(settlement));
    confirm.disabled = true;
    options.hidden = true;
    error.hidden = true;
    const qr = options.querySelector('details');
    if (qr) qr.open = false;

    try {
      const response = await fetch(settlement.action, {
        method: 'POST', body, headers: {Accept:'application/json'}, redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (response.status === 204) {
        openBill();
        return;
      }
      if (response.status === 409) {
        billUrl.searchParams.set('review','changed');
        openBill();
        return;
      }
      if (response.status !== 400) throw new Error('Confirmation status unavailable');
      const {message} = await response.json();
      error.textContent = message;
      error.hidden = false;
      options.hidden = false;
      confirm.disabled = false;
    } catch {
      error.textContent = 'Confirmation status is unknown. Reopen the bill to check the saved payment. If it shows Unpaid, verify the original payment before confirming.';
      error.hidden = false;
      reopen.hidden = false;
    }
  });
}

const activation = document.querySelector('[data-activate-table-code]');
if (activation) {
  const activate = activation.querySelector('button');
  const result = document.querySelector('[data-table-code-result]');
  activation.addEventListener('submit', async event => {
    event.preventDefault();
    const body = new URLSearchParams(new FormData(activation));
    body.set('inline','yes');
    activate.disabled = true;
    result.textContent = '';
    try {
      const response = await fetch(activation.action, {
        method:'POST', body, headers:{Accept:'text/html'}, redirect:'error', signal:AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Table code unavailable');
      result.innerHTML = await response.text();
    } catch {
      result.textContent = 'Could not display a table code. Activate a new code before sharing it.';
    } finally {
      activate.disabled = false;
    }
  });
}

for (const [selector, path] of [['[data-staff-alerts]', '/owner/staff-alerts'], ['[data-owner-overview]', '/owner/overview']]) {
  const liveSection = document.querySelector(selector);
  if (!liveSection) continue;
  refreshEveryFourSeconds(async () => {
    const response = await fetch(path, {signal: AbortSignal.timeout(10000)});
    if (response.status === 401) {
      window.location.assign('/owner/login');
      return false;
    }
    if (!response.ok) return;
    const fragment = document.createElement('template');
    fragment.innerHTML = await response.text();
    if (liveSection.innerHTML !== fragment.innerHTML && !liveSection.contains(document.activeElement)) {
      liveSection.replaceChildren(fragment.content);
    }
  });
}
