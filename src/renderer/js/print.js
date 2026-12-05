// Lays out rendered pages one per sheet. The URL fragment is "<job>.<count>".
(() => {
  const m = /^#(\d{1,12})\.(\d{1,5})$/i.exec(location.hash);
  if (!m) {
    document.title = 'ready';
    return;
  }
  const [, job, n] = m;
  const loads = [];
  for (let i = 0; i < Math.min(+n, 5000); i++) {
    const page = document.createElement('div');
    page.className = 'page';
    const img = document.createElement('img');
    img.alt = '';
    page.appendChild(img);
    document.body.appendChild(page);
    loads.push(new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = () => {
        page.remove();
        resolve();
      };
      img.src = `pdfb://print/${job}/${i}`;
    }));
  }
  Promise.all(loads).then(() => {
    document.title = 'ready';
  });
})();
