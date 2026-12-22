document.querySelectorAll('.photo-frame img').forEach(image=>{
  image.addEventListener('error',()=>{image.hidden=true;});
  if (image.complete && !image.naturalWidth) image.hidden=true;
});
for (const editor of document.querySelectorAll('.photo-editor')) {
  const form=editor.closest('form');
  const frame=editor.querySelector('.photo-frame');
  const original=frame.querySelector('img')?.getAttribute('src')||'';
  const file=editor.querySelector('input[type=file]');
  const status=editor.querySelector('[data-photo-status]');
  const source=editor.querySelector('[data-source]');
  function preview(url) {
    frame.querySelector('img')?.remove();
    if (!url) return;
    const image=new Image();
    image.alt='Dish photo preview';
    image.referrerPolicy='no-referrer';
    image.onerror=()=>{image.hidden=true;status.textContent='This image could not be loaded.';};
    image.src=url;
    frame.append(image);
  }
  function safeUrl(value) {
    try {return new URL(value).protocol==='https:' ? value : '';}
    catch {return '';}
  }
  editor.querySelector('[data-search]').onclick=()=>{
    const dish=form.elements.en.value.trim();
    if (!dish) {status.textContent='Enter the English dish name first.';return;}
    window.open('https://www.google.com/search?tbm=isch&q='+encodeURIComponent(dish),'_blank','noopener,noreferrer');
  };
  form.elements.photoUrl.oninput=()=>{
    file.value='';
    form.elements.upload.value='';
    form.elements.removePhoto.checked=false;
    form.elements.approvePhoto.checked=false;
    preview(safeUrl(form.elements.photoUrl.value)||original);
  };
  form.elements.photoSource.oninput=()=>{
    const url=safeUrl(form.elements.photoSource.value);
    source.hidden=!url;
    if (url) source.href=url;
    form.elements.approvePhoto.checked=false;
  };
  form.elements.removePhoto.onchange=()=>preview(form.elements.removePhoto.checked?'':form.elements.upload.value||safeUrl(form.elements.photoUrl.value)||original);
  file.onchange=()=>{
    const selected=file.files[0];
    form.elements.upload.value='';
    form.elements.photoUrl.value='';
    form.elements.photoSource.value='';
    source.hidden=true;
    form.elements.removePhoto.checked=false;
    form.elements.approvePhoto.checked=false;
    if (!selected || selected.size>1024*1024 || !/^image\/(jpeg|png|webp)$/.test(selected.type)) {
      status.textContent=selected?'Choose a JPEG, PNG, or WebP image up to 1 MB.':'';
      preview(original);
      return;
    }
    const reader=new FileReader();
    const submit=form.querySelector('button:not([type=button])');
    submit.disabled=true;
    reader.onload=()=>{
      if (file.files[0]===selected) {
        form.elements.upload.value=reader.result;
        preview(reader.result);
        status.textContent='Review and approve the preview before saving.';
      }
      submit.disabled=false;
    };
    reader.onerror=()=>{status.textContent='The photo could not be read.';submit.disabled=false;};
    reader.readAsDataURL(selected);
  };
}
