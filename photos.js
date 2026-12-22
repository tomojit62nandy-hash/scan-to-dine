document.querySelectorAll('.photo-frame img').forEach(image => {
  image.addEventListener('error', () => { image.hidden = true; });
  if (image.complete && !image.naturalWidth) image.hidden = true;
});

function secureImageUrl(value) {
  if (!URL.canParse(value)) return '';
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
}

for (const editor of document.querySelectorAll('.photo-editor')) {
  const form = editor.closest('form');
  const {upload, photoUrl, photoSource, approvePhoto, removePhoto} = form.elements;
  const frame = editor.querySelector('.photo-frame');
  const original = frame.querySelector('img')?.getAttribute('src') || '';
  const file = editor.querySelector('input[type=file]');
  const pick = editor.querySelector('[data-upload]');
  const remove = editor.querySelector('[data-remove]');
  const attribution = editor.querySelector('[data-current-attribution]');
  const web = editor.querySelector('details');
  const status = editor.querySelector('[data-photo-status]');
  const save = form.querySelector('button:not([type=button])');
  let reader;

  function renderPhoto() {
    const pending = upload.value || secureImageUrl(photoUrl.value);
    const url = removePhoto.checked ? '' : pending || original;
    remove.hidden = !(original || pending || removePhoto.checked);
    attribution.hidden = Boolean(pending || removePhoto.checked);
    pick.textContent = url ? 'Replace photo' : 'Upload photo';
    frame.querySelector('img')?.remove();
    if (!url) return;

    const image = new Image();
    image.alt = pending ? 'Dish photo preview' : 'Current dish photo';
    image.referrerPolicy = 'no-referrer';
    image.onerror = () => {
      image.hidden = true;
      if (pending && image.isConnected) status.textContent = 'This image could not be previewed.';
    };
    image.src = url;
    frame.append(image);
  }

  function clearUpload() {
    reader?.abort();
    reader = undefined;
    file.value = '';
    upload.value = '';
    save.disabled = false;
  }

  function updateWebRequirements() {
    const hasUrl = Boolean(photoUrl.value.trim());
    photoSource.required = hasUrl;
    approvePhoto.required = hasUrl;
  }

  function clearWebImage() {
    for (const field of web.querySelectorAll('input:not([type=checkbox])')) field.value = '';
    approvePhoto.checked = false;
    updateWebRequirements();
  }

  pick.onclick = () => file.click();
  web.addEventListener('invalid', () => { web.open = true; }, true);
  editor.querySelector('[data-search]').onclick = () => {
    const dish = form.elements.en.value.trim();
    if (!dish) {
      status.textContent = 'Enter the English dish name first.';
      form.elements.en.focus();
      return;
    }
    window.open('https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(dish), '_blank', 'noopener,noreferrer');
  };
  photoUrl.oninput = () => {
    clearUpload();
    removePhoto.checked = false;
    approvePhoto.checked = false;
    updateWebRequirements();
    status.textContent = '';
    renderPhoto();
  };
  photoSource.oninput = () => { approvePhoto.checked = false; };
  removePhoto.onchange = () => {
    if (removePhoto.checked) {
      clearUpload();
      clearWebImage();
    }
    status.textContent = removePhoto.checked ? 'Save the dish to remove its photo.' : '';
    renderPhoto();
  };
  file.onchange = () => {
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(selected.type)) {
      file.value = '';
      status.textContent = 'Choose a JPEG, PNG, or WebP image up to 1 MB.';
      return;
    }

    clearUpload();
    clearWebImage();
    removePhoto.checked = false;
    status.textContent = '';
    const reading = new FileReader();
    reader = reading;
    save.disabled = true;
    reading.onload = () => {
      if (reader !== reading) return;
      upload.value = reading.result;
      status.textContent = 'Photo ready to save with the dish.';
      renderPhoto();
    };
    reading.onerror = () => {
      if (reader !== reading) return;
      status.textContent = 'The photo could not be read.';
      renderPhoto();
    };
    reading.onloadend = () => {
      if (reader !== reading) return;
      reader = undefined;
      save.disabled = false;
    };
    reading.readAsDataURL(selected);
  };
}

const paymentSettings = document.querySelector('form[action="/owner/payments"]');
if (paymentSettings) {
  const file = paymentSettings.querySelector('input[type=file]');
  const upload = paymentSettings.elements.upiQr;
  const remove = paymentSettings.elements.removeQr;
  const status = paymentSettings.querySelector('[data-payment-upload-status]');
  const save = paymentSettings.querySelector('button');
  let reading;

  file.onchange = () => {
    reading?.abort();
    const selected = file.files[0];
    upload.value = '';
    save.disabled = false;
    status.textContent = '';
    if (!selected) return;
    if (selected.size > 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(selected.type)) {
      status.textContent = 'Choose a JPEG, PNG, or WebP payment QR up to 1 MB.';
      file.value = '';
      return;
    }
    if (remove) remove.checked = false;
    const reader = new FileReader();
    reading = reader;
    save.disabled = true;
    reader.onload = () => {
      if (reading !== reader) return;
      upload.value = reader.result;
      status.textContent = 'Payment QR ready to save.';
    };
    reader.onerror = () => {
      if (reading === reader) status.textContent = 'The payment QR could not be read.';
    };
    reader.onloadend = () => {
      if (reading !== reader) return;
      reading = undefined;
      save.disabled = false;
    };
    reader.readAsDataURL(selected);
  };
}
