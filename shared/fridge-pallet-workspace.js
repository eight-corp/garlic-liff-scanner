(function () {
  'use strict';

  window.bindFridgePalletWorkspace = function (selectPallet) {
    const divider = document.getElementById('batch-pallet-divider');
    const main = divider.closest('main');
    const preview = document.getElementById('batch-print-preview');
    const picker = document.getElementById('qrPanel');
    const mime = 'application/x-garlic-pallet';
    let split = 42;
    let draggedNumber = '';
    let highlighted;

    const resizePreview = entries => {
      const width = entries[0].contentRect.width;
      if (width > 2) preview.style.setProperty('--batch-preview-scale', (width - 2) / (297 * 96 / 25.4));
    };
    new ResizeObserver(resizePreview).observe(preview);

    function setSplit(percent) {
      split = Math.round(Math.max(28, Math.min(65, percent)));
      main.style.setProperty('--batch-list-width', split + '%');
      divider.setAttribute('aria-valuenow', String(split));
    }

    divider.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      divider.focus();
      divider.setPointerCapture(event.pointerId);
    });
    divider.addEventListener('pointermove', event => {
      if (!divider.hasPointerCapture(event.pointerId)) return;
      const bounds = main.getBoundingClientRect();
      setSplit((event.clientX - bounds.left) / bounds.width * 100);
    });
    divider.addEventListener('keydown', event => {
      const next = { ArrowLeft: split - 3, ArrowRight: split + 3, Home: 28, End: 65 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      setSplit(next);
    });

    function highlight(target) {
      highlighted?.classList.remove('is-drag-over');
      highlighted = target;
      highlighted?.classList.add('is-drag-over');
    }

    document.getElementById('registeredPalletRows').addEventListener('dragstart', event => {
      const row = event.target.closest('tr[data-edit-pallet][draggable="true"]');
      if (!row) return;
      draggedNumber = row.dataset.editPallet;
      event.dataTransfer.setData(mime, draggedNumber);
      event.dataTransfer.setData('text/plain', draggedNumber);
      event.dataTransfer.effectAllowed = 'copy';
    });
    document.addEventListener('dragend', () => { draggedNumber = ''; highlight(null); });
    picker.addEventListener('dragover', event => {
      const target = event.target.closest('[data-pallet-drop]');
      if (!draggedNumber || !target) { highlight(null); return; }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      highlight(target);
    });
    picker.addEventListener('dragleave', event => {
      if (highlighted && !highlighted.contains(event.relatedTarget)) highlight(null);
    });
    picker.addEventListener('drop', event => {
      const target = event.target.closest('[data-pallet-drop]');
      if (!draggedNumber || !target) return;
      event.preventDefault();
      const number = event.dataTransfer.getData(mime);
      highlight(null);
      if (number !== draggedNumber) return;
      selectPallet(target.dataset.palletDrop, number);
    });
  };
})();
