// Komunikace s Python backendem (klipko/server.py).

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Něco se pokazilo.');
    err.detail = data.detail || '';
    throw err;
  }
  return data;
}

export const api = {
  state: () => request('GET', '/api/state'),
  media: () => request('GET', '/api/media'),
  job: (id) => request('GET', `/api/jobs/${id}`),
  saveProject: (project) => request('PUT', '/api/project', project),
  importPaths: (paths) => request('POST', '/api/import-paths', { paths }),
  importSfx: (file) => request('POST', '/api/import-sfx', { file }),
  importMusic: (file) => request('POST', '/api/import-music', { file }),
  startExport: (project, quality, duck = null, looks = null, texts = null) => request('POST', '/api/export', { project, quality, duck, looks, texts }),
  transcribe: (mediaId) => request('POST', '/api/transcribe', { mediaId }),
  reveal: (file) => request('POST', '/api/reveal', { file }),

  /** Nahraje soubor (přetažený do okna). fetch neumí hlásit průběh, proto XHR. */
  upload(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* nic */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(Object.assign(new Error(data.error || 'Nahrání se nepovedlo.'), { detail: data.detail }));
      };
      xhr.onerror = () => reject(new Error('Spojení s programem se přerušilo.'));
      xhr.send(file);
    });
  },
};

/** Čeká na dokončení úlohy na pozadí a průběžně hlásí stav. */
export async function waitForJob(job, onUpdate) {
  while (job.status === 'queued' || job.status === 'running') {
    onUpdate?.(job);
    await new Promise((r) => setTimeout(r, 400));
    job = await api.job(job.id);
  }
  onUpdate?.(job);
  return job;
}

/** Jsme v okně programu (pywebview), nebo jen v prohlížeči? */
export const native = () => window.pywebview?.api;
