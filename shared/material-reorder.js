(function () {
  'use strict';
  const format = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 3 });
  window.renderMaterialReorder = function (banner, rows) {
    const low = rows.filter((row) => row.is_active && Number(row.reorder_level) > 0
      && Number(row.quantity) < Number(row.reorder_level));
    const text = low.map((row) => {
      const name = [row.material_name, row.supplier_name].filter(Boolean).join(' / ');
      return `${name}　残り ${format.format(row.quantity)} ${row.unit_name}（発注点 ${format.format(row.reorder_level)}）`;
    }).join('　／　');
    const message = banner.querySelector('.reorder-message');
    if (message.textContent !== text) {
      message.textContent = text;
      message.style.setProperty('--reorder-duration',`${Math.max(20,13+text.length*0.22)}s`);
    }
    banner.hidden = !low.length;
  };
})();
