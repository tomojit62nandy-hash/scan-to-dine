const guestMenu = document.querySelector('[data-guest-menu]');
if (guestMenu) {
  const badge = document.querySelector('[data-cart-badge]');
  const count = badge.querySelector('[data-cart-count]');
  const cart = guestMenu.querySelector('#cart');
  const key = 'scantodine:guest:' + guestMenu.dataset.guestMenu;

  try {
    if (!sessionStorage.getItem(key + ':menu-seen')) {
      sessionStorage.setItem(key + ':menu-seen','1');
      guestMenu.classList.add('guest-menu-enter');
    }
    const previousCount = sessionStorage.getItem(key + ':before-add');
    sessionStorage.removeItem(key + ':before-add');
    if (previousCount !== null && Number(count.textContent) > Number(previousCount)) {
      count.classList.add('guest-cart-added');
    }
  } catch {
    // The menu and cart remain usable when browser storage is disabled.
  }

  guestMenu.addEventListener('submit',event=>{
    if (event.submitter?.name !== 'action' || event.submitter.value !== 'add') return;
    try {
      sessionStorage.setItem(key + ':before-add',count.textContent);
    } catch {}
  });

  badge.addEventListener('click',event=>{
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    cart.classList.add('guest-cart-enter');
  });
  cart.addEventListener('animationend',event=>{
    if (event.target === cart && event.animationName === 'guest-cart-rise') cart.classList.remove('guest-cart-enter');
  });
}

const orderCheck = document.querySelector('.guest-confirmation-check');
if (orderCheck) {
  const url = new URL(window.location.href);
  if (url.searchParams.get('placed') === '1') {
    url.searchParams.delete('placed');
    window.history.replaceState(window.history.state,'',url);
    orderCheck.classList.add('guest-confirmation-enter');
  }
}
