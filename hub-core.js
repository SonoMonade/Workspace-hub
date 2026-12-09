/* Utility condivise per i micro-tool del Workspace Hub */
(function (global) {
  let toastTimer = null;

  function showToast(message) {
    const toast = document.getElementById('toastBox');
    const msgEl = document.getElementById('toastMessage');
    if (!toast || !msgEl) return;
    msgEl.textContent = message;
    toast.style.display = 'flex';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.style.display = 'none';
    }, 3200);
  }

  function loadStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed !== null && parsed !== undefined ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      showToast('Spazio locale esaurito');
      return false;
    }
  }

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadJson(data, filename) {
    downloadFile(JSON.stringify(data, null, 2), filename, 'application/json;charset=utf-8');
  }

  function downloadCsv(headers, rows, filename) {
    const escapeCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const csvLines = [
      headers.map(escapeCell).join(','),
      ...rows.map((row) => headers.map((h) => escapeCell(row[h])).join(','))
    ];
    downloadFile(csvLines.join('\n'), filename, 'text/csv;charset=utf-8');
  }

  function formatEuro(num) {
    const val = Number(num) || 0;
    return '€ ' + val.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  global.WorkspaceHub = {
    showToast,
    loadStorage,
    saveStorage,
    downloadJson,
    downloadCsv,
    formatEuro,
    escapeHtml
  };
})(window);
