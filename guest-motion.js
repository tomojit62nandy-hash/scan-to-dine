function flyDishToCart(button) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !Element.prototype.animate) return;

  const insideViewport = rect => rect.width > 0 && rect.height > 0 &&
    rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
  const icon = Array.from(document.querySelectorAll('[data-cart-target]')).find(target =>
    getComputedStyle(target).visibility === 'visible' && insideViewport(target.getBoundingClientRect()));
  const photo = button.closest('.dish')?.querySelector('.dish-photo');
  if (!icon || !photo) return;

  const source = photo.getBoundingClientRect();
  const visibleTop = Math.max(0,source.top);
  const visibleBottom = Math.min(innerHeight,source.bottom);
  const origin = visibleBottom - visibleTop >= 24 ? source : button.getBoundingClientRect();
  const startX = origin.left + origin.width / 2;
  const startY = (Math.max(0,origin.top) + Math.min(innerHeight,origin.bottom)) / 2;
  const target = icon.getBoundingClientRect();
  const dx = target.left + target.width / 2 - startX;
  const dy = target.top + target.height / 2 - startY;
  const mobile = matchMedia('(max-width: 720px)').matches;
  const arc = mobile ? 32 : -20;

  const thumbnail = photo.cloneNode(true);
  thumbnail.classList.add('guest-cart-flight');
  thumbnail.setAttribute('aria-hidden','true');
  thumbnail.style.left = startX + 'px';
  thumbnail.style.top = startY + 'px';
  const photoImage = photo.querySelector('img');
  if (!photoImage?.naturalWidth || photoImage.hidden) thumbnail.querySelector('img')?.remove();
  document.body.append(thumbnail);

  const frame = (progress,curve,scale) => {
    const y = startY + dy * progress + curve;
    const boundedY = Math.max(12, Math.min(innerHeight - 12,y));
    return {offset:progress,transform:`translate(${dx * progress}px,${boundedY - startY}px) scale(${scale})`};
  };
  const flight = thumbnail.animate([
    {transform:'translate(0,0) scale(1)'},
    frame(.35,arc,.87),
    frame(.72,arc * .75,.52),
    {transform:`translate(${dx}px,${dy}px) scale(.15)`,opacity:.25},
  ],{duration:440,easing:'cubic-bezier(.25,.65,.45,1)'});
  const remove = () => thumbnail.remove();
  flight.finished.then(remove,remove);
}

function setupGuestCart(menu) {
  let saved = JSON.parse(menu.dataset.cartQuantities);
  const pending = [];
  const counts = document.querySelectorAll('[data-cart-count]');
  const contents = menu.querySelector('[data-cart-contents]');
  const checkout = menu.querySelector('[data-cart-checkout]');
  const checkoutButton = checkout.querySelector('[value="checkout"]');
  const error = menu.querySelector('[data-cart-error]');
  const quantity = (current,delta) => Math.max(0,Math.min(30,(current || 0) + delta));
  let saving = false;
  let canCheckout = !checkoutButton.disabled;

  function redrawCount() {
    const quantities = {...saved};
    for (const {item,delta} of pending) {
      quantities[item] = quantity(quantities[item],delta);
    }
    const count = Object.values(quantities).reduce((sum,value)=>sum + value,0);
    for (const element of counts) {
      if (element.textContent !== String(count)) element.textContent = count;
    }
  }

  async function saveCart() {
    if (saving) return;
    saving = true;
    error.hidden = true;
    checkoutButton.disabled = true;

    // Send one mutation at a time so the next request sees the updated cart cookie.
    try {
      while (pending.length) {
        const {url,body} = pending[0];
        const response = await fetch(url,{
          method:'POST',
          headers:{Accept:'application/json'},
          body,
          keepalive:true,
          signal:AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error('Cart update failed');
        const result = await response.json();
        saved = result.quantities;
        canCheckout = result.canCheckout;
        pending.shift();
        contents.innerHTML = result.html;
        checkout.hidden = Object.keys(saved).length === 0;
        redrawCount();
      }
    } catch {
      pending.length = 0;
      redrawCount();
      canCheckout = false;
      error.hidden = false;
    } finally {
      saving = false;
      checkoutButton.disabled = !canCheckout;
    }
  }

  menu.addEventListener('submit',event=>{
    const button = event.submitter;
    if (button?.name !== 'action' || !['add','remove'].includes(button.value)) return;
    event.preventDefault();
    const body = new URLSearchParams(new FormData(event.target));
    body.set('action',button.value);
    const item = body.get('item');
    const delta = button.value === 'add' ? 1 : -1;
    const current = pending.filter(change=>change.item === item)
      .reduce((value,change)=>quantity(value,change.delta),saved[item] || 0);
    pending.push({url:event.target.getAttribute('action'),body,item,delta});
    redrawCount();
    if (delta === 1 && current < 30) flyDishToCart(button);
    saveCart();
  });
}

const guestMenu = document.querySelector('[data-guest-menu]');
if (guestMenu) {
  const badge = document.querySelector('[data-cart-badge]');
  const cart = guestMenu.querySelector('#cart');
  const key = 'scantodine:guest:' + guestMenu.dataset.guestMenu;

  try {
    if (!sessionStorage.getItem(key + ':menu-seen')) {
      sessionStorage.setItem(key + ':menu-seen','1');
      guestMenu.classList.add('guest-menu-enter');
    }
  } catch {
    // The menu and cart remain usable when browser storage is disabled.
  }

  if (typeof fetch === 'function' && typeof AbortSignal.timeout === 'function') setupGuestCart(guestMenu);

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
