/* Съели сумели — app.js
   Логика: меню, корзина (localStorage), модальные окна, оформление, бронирование.
   Заказы и брони уходят в Telegram через воркер (js/config.js → server/README.md);
   без orderEndpoint сайт работает в демо-режиме. */
(() => {
  'use strict';

  const MENU = window.SYELI_MENU;
  if (!MENU) return;

  /* ---------- helpers ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const nf = new Intl.NumberFormat('ru-RU');
  const price = (n) => `${nf.format(n)}\u00A0₽`;
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const normalize = (s) => String(s ?? '').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');

  const plural = (n, forms) => {
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return forms[0];
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return forms[1];
    return forms[2];
  };
  const countText = (n) => plural(n, ['товар', 'товара', 'товаров']);

  /* ---------- data maps ---------- */
  const itemMap = new Map();
  const categoryMap = new Map();
  for (const cat of MENU.categories) {
    categoryMap.set(cat.id, cat);
    for (const item of cat.items) itemMap.set(item.id, { ...item, categoryLabel: cat.label });
  }
  const allItems = [...itemMap.values()];
  const popularItems = (MENU.popularIds || []).map((id) => itemMap.get(id)).filter(Boolean);

  const PHONE_MAIN = { text: '+7 (3532) 45-10-20', tel: '+73532451020' };

  /* ---------- интеграция с рестораном (Telegram через воркер) ---------- */
  const CONFIG = window.SYELI_CONFIG || {};
  const ORDER_ENDPOINT = String(CONFIG.orderEndpoint || '').trim().replace(/\/+$/, '');
  const LIVE_ORDERS = Boolean(ORDER_ENDPOINT);

  async function postToRestaurant(payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(ORDER_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      if (!res.ok || !data || data.ok !== true) throw new Error('request_failed');
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function setBusy(btn, busy, busyText) {
    if (!btn) return;
    if (busy) {
      if (btn.dataset.restore === undefined) btn.dataset.restore = btn.innerHTML;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.textContent = busyText || 'Отправляем…';
    } else {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      if (btn.dataset.restore !== undefined) {
        btn.innerHTML = btn.dataset.restore;
        delete btn.dataset.restore;
      }
    }
  }

  /* ---------- elements ---------- */
  const headerEl = $('#site-header');
  const cartDialog = $('#cart-dialog');
  const productDialog = $('#product-dialog');
  const checkoutDialog = $('#checkout-dialog');
  const bookingDialog = $('#booking-dialog');
  const lightboxDialog = $('#lightbox-dialog');
  const mobileNav = $('#mobile-nav');
  const hitsTrack = $('#hits-track');
  const menuTabsEl = $('#menu-tabs');
  const menuGrid = $('#menu-grid');
  const menuStatus = $('#menu-status');
  const searchInput = $('#menu-search');
  const searchClear = $('.menu-search__clear');
  const cartLive = $('#cart-live');
  const toastRegion = $('#toast-region');
  const mobileBar = $('#mobile-cart-bar');
  const menuToggleBtn = $('.menu-toggle');
  const carousel = $('[data-carousel]');
  const carouselTrack = $('#hits-track');
  const prevBtn = $('[data-carousel-prev]');
  const nextBtn = $('[data-carousel-next]');

  const popoverSupported = typeof toastRegion.showPopover === 'function';
  if (popoverSupported) document.documentElement.classList.add('popover-supported');

  /* ---------- state ---------- */
  const STORAGE_KEY = 'syeli-cart-v1';
  const MAX_QTY = 99;

  let cart = loadCart();
  let uiMethod = 'pickup';
  let activeCategory = 'popular';
  let searchQuery = '';
  let galleryItems = [];
  let galleryIndex = 0;
  let productQty = 1;
  let productInCartAtOpen = 0;
  let lastOrder = null;
  let orderPlaced = false;

  function loadCart() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};
      const clean = {};
      for (const [id, qty] of Object.entries(parsed)) {
        if (itemMap.has(id) && Number.isInteger(qty) && qty > 0) {
          clean[id] = Math.min(qty, MAX_QTY);
        }
      }
      return clean;
    } catch (e) {
      return {};
    }
  }
  function saveCart() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cart)); } catch (e) { /* ignore */ }
  }
  const getQty = (id) => cart[id] || 0;
  const cartCount = () => Object.values(cart).reduce((a, b) => a + b, 0);
  const cartSubtotal = () => Object.entries(cart).reduce((sum, [id, q]) => sum + itemMap.get(id).price * q, 0);
  const cartItems = () => Object.entries(cart).map(([id, q]) => ({ item: itemMap.get(id), qty: q }));

  /* ---------- toasts & live region ---------- */
  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    toastRegion.appendChild(toast);
    if (popoverSupported && !toastRegion.matches(':popover-open')) {
      try { toastRegion.showPopover(); } catch (e) { /* ignore */ }
    }
    setTimeout(() => {
      toast.classList.add('is-leaving');
      setTimeout(() => {
        toast.remove();
        if (!toastRegion.children.length && popoverSupported) {
          try { toastRegion.hidePopover(); } catch (e) { /* ignore */ }
        }
      }, 200);
    }, 2600);
  }

  function announce(text) { cartLive.textContent = text; }

  /* ---------- dialogs ---------- */
  function openDialog(dialog) {
    if (!dialog.open) dialog.showModal();
    syncBodyLock();
  }
  function closeDialog(dialog) { if (dialog.open) dialog.close(); }

  function syncBodyLock() {
    const anyOpen = $$('dialog[open]').length > 0;
    document.body.classList.toggle('is-locked', anyOpen);
  }
  document.addEventListener('close', () => {
    requestAnimationFrame(syncBodyLock);
  }, true);

  // Клик по фону (по самому <dialog> вне содержимого) — закрыть.
  document.addEventListener('click', (e) => {
    const dialog = e.target instanceof Element ? e.target.closest('dialog') : null;
    if (dialog && e.target === dialog) dialog.close();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-close-dialog]') : null;
    if (!btn) return;
    const dialog = btn.closest('dialog');
    if (dialog) dialog.close();
  });

  // Ссылки-якоря внутри открытых диалогов: закрыть и проскроллить.
  document.addEventListener('click', (e) => {
    const link = e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
    if (!link) return;
    const dialog = link.closest('dialog');
    if (!dialog || !dialog.open) return;
    const hash = link.getAttribute('href');
    if (!hash || hash === '#') return;
    const target = document.querySelector(hash);
    e.preventDefault();
    dialog.close();
    if (target) {
      setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
  });

  // close не всплывает — ловим на capture-фазе.
  document.addEventListener('close', (e) => {
    const dialog = e.target;
    if (dialog === mobileNav) menuToggleBtn.setAttribute('aria-expanded', 'false');
    if (dialog === checkoutDialog && orderPlaced && cartDialog.open) cartDialog.close();
    requestAnimationFrame(syncBodyLock);
  }, true);

  /* ---------- qty controls (data-control) ---------- */
  function controlHtml(id) {
    const item = itemMap.get(id);
    if (!item) return '';
    const qty = getQty(id);
    if (!qty) {
      return `<button type="button" class="qty-control__add" data-add data-id="${escapeHtml(id)}" aria-label="Добавить «${escapeHtml(item.title)}» в корзину">` +
        `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-plus"></use></svg></button>`;
    }
    return `<div class="qty-control__stepper" role="group" aria-label="«${escapeHtml(item.title)}»: количество">` +
      `<button type="button" class="qty-control__step" data-dec data-id="${escapeHtml(id)}" aria-label="Уменьшить количество «${escapeHtml(item.title)}»">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-minus"></use></svg></button>` +
      `<span class="qty-control__qty" data-qty aria-live="polite">${qty}</span>` +
      `<button type="button" class="qty-control__step" data-inc data-id="${escapeHtml(id)}" aria-label="Увеличить количество «${escapeHtml(item.title)}»">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-plus"></use></svg></button></div>`;
  }

  function syncControls() {
    $$('[data-control][data-item-id]').forEach((el) => {
      el.innerHTML = controlHtml(el.dataset.itemId);
    });
  }

  function syncCartUI() {
    // Восстановление фокуса внутри корзины после перерисовки.
    const active = document.activeElement;
    let focusInfo = null;
    if (active instanceof Element && cartDialog.open && cartDialog.contains(active)) {
      const action = active.dataset.add !== undefined ? 'add' : (active.dataset.inc !== undefined ? 'inc' : (active.dataset.dec !== undefined ? 'dec' : (active.dataset.cartAction ?? null)));
      if (action) focusInfo = { action, id: active.dataset.id };
    }

    const count = cartCount();
    const subtotal = cartSubtotal();

    $$('[data-cart-count]').forEach((el) => { el.textContent = String(count); });
    $$('[data-cart-total]').forEach((el) => { el.textContent = price(subtotal); });
    $$('[data-open-cart]').forEach((btn) => {
      btn.setAttribute('aria-label', `Корзина, ${count} ${countText(count)}`);
    });
    mobileBar.hidden = count === 0;
    document.body.classList.toggle('has-cart', count > 0);

    syncControls();

    if (cartDialog.open) {
      renderCartDialog();
      if (focusInfo) {
        const sel = focusInfo.action === 'add'
          ? `[data-add][data-id="${CSS.escape(focusInfo.id)}"]`
          : `[data-${focusInfo.action}][data-id="${CSS.escape(focusInfo.id)}"]`;
        const target = cartDialog.querySelector(sel);
        if (target) target.focus();
        else {
          const fallback = cartDialog.querySelector('[data-inc]') || cartDialog.querySelector('[data-close-dialog]');
          fallback?.focus();
        }
      }
    }
  }

  function changeQty(id, delta) {
    const item = itemMap.get(id);
    if (!item) return;
    const next = Math.min(Math.max((cart[id] || 0) + delta, 0), MAX_QTY);
    if (next === (cart[id] || 0)) return;
    if (next === 0) delete cart[id];
    else cart[id] = next;
    saveCart();
    syncCartUI();
    announce(`${item.title}: ${next === 0 ? 'удалено из корзины' : `${next} шт. В корзине ${cartCount()} ${countText(cartCount())} на сумму ${price(cartSubtotal())}`}`);
  }

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-add],[data-inc],[data-dec]') : null;
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.add !== undefined) {
      changeQty(id, 1);
      const item = itemMap.get(id);
      showToast(`${item.title} — в корзине`);
    } else if (btn.dataset.inc !== undefined) {
      changeQty(id, 1);
    } else if (btn.dataset.dec !== undefined) {
      changeQty(id, -1);
    }
  });

  /* ---------- dish cards ---------- */
  function mediaHtml(item) {
    if (item.photo) {
      return `<img src="${escapeHtml(item.photo)}" alt="" width="700" height="700" loading="lazy" decoding="async">`;
    }
    const cat = categoryMap.get(item.category);
    const iconId = cat?.icon ? `cat-${cat.icon}` : 'cat-hot';
    return `<span class="dish-card__art" aria-hidden="true"><svg class="icon" focusable="false"><use href="#${iconId}"></use></svg></span>`;
  }

  function badgeHtml(item) {
    if (item.popular) return `<span class="dish-card__badge"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-star"></use></svg>Хит</span>`;
    if (item.category === 'seasonal') return `<span class="dish-card__badge"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-check"></use></svg>Сезон</span>`;
    return '';
  }

  function dishCardHtml(item) {
    const id = escapeHtml(item.id);
    return `<article class="dish-card">` +
      `<div class="dish-card__media-wrap">` +
      `<button type="button" class="dish-card__media" data-open-item="${id}" aria-label="Открыть «${escapeHtml(item.title)}» — описание">` +
      `${mediaHtml(item)}${badgeHtml(item)}</button>` +
      `<div class="dish-card__control qty-control" data-control data-item-id="${id}">${controlHtml(item.id)}</div>` +
      `</div>` +
      `<div class="dish-card__body">` +
      `<h3 class="dish-card__title"><button type="button" class="dish-card__title-btn" data-open-item="${id}">${escapeHtml(item.title)}</button></h3>` +
      (item.short ? `<p class="dish-card__desc">${escapeHtml(item.short)}</p>` : '') +
      `<div class="dish-card__footer">` +
      `<span class="dish-card__price">${price(item.price)}</span>` +
      `<span class="dish-card__weight">${escapeHtml(item.weight || '')}</span>` +
      `</div></div></article>`;
  }

  function renderHits() {
    hitsTrack.innerHTML = popularItems.map((item) => `<li class="carousel__item">${dishCardHtml(item)}</li>`).join('');
  }

  /* ---------- carousel controls ---------- */
  function scrollCarousel(dir) {
    const first = carouselTrack.querySelector('.carousel__item');
    const step = first ? first.offsetWidth + 16 : 300;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    carouselTrack.scrollBy({ left: dir * step * 2, behavior: reduced ? 'auto' : 'smooth' });
  }
  prevBtn?.addEventListener('click', () => scrollCarousel(-1));
  nextBtn?.addEventListener('click', () => scrollCarousel(1));

  function updateCarouselButtons() {
    if (!carouselTrack) return;
    const maxScroll = carouselTrack.scrollWidth - carouselTrack.clientWidth;
    if (prevBtn) prevBtn.disabled = carouselTrack.scrollLeft <= 4;
    if (nextBtn) nextBtn.disabled = carouselTrack.scrollLeft >= maxScroll - 4;
  }
  carouselTrack.addEventListener('scroll', () => requestAnimationFrame(updateCarouselButtons), { passive: true });
  window.addEventListener('resize', updateCarouselButtons);

  /* ---------- menu tabs / search / grid ---------- */
  function tabLabel(cat) { return cat.short || cat.label; }

  function renderTabs() {
    const cats = [{ id: 'popular', label: 'Популярное', short: 'Популярное' }, ...MENU.categories];
    menuTabsEl.innerHTML = cats.map((cat) => {
      const selected = !searchQuery && activeCategory === cat.id;
      return `<button type="button" class="menu-tab" role="tab" id="tab-${escapeHtml(cat.id)}" aria-selected="${selected}" aria-controls="menu-grid" tabindex="${selected ? 0 : -1}">${escapeHtml(tabLabel(cat))}</button>`;
    }).join('');
  }

  function filteredItems() {
    if (searchQuery) {
      const q = normalize(searchQuery);
      return allItems.filter((item) => {
        const cat = categoryMap.get(item.category);
        return normalize(item.title).includes(q)
          || normalize(item.desc || '').includes(q)
          || normalize(item.short || '').includes(q)
          || normalize(cat?.label || '').includes(q);
      });
    }
    if (activeCategory === 'popular') return popularItems;
    return categoryMap.get(activeCategory)?.items || [];
  }

  function renderMenuGrid() {
    const items = filteredItems();
    const q = searchQuery;

    menuGrid.innerHTML = items.length
      ? items.map((item) => `<li>${dishCardHtml(item)}</li>`).join('')
      : `<li class="menu-empty">` +
        `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-search"></use></svg>` +
        `<h3>Ничего не нашлось</h3>` +
        `<p>Попробуйте другое название или посмотрите всё меню.</p>` +
        `<button type="button" class="btn btn--outline btn--sm" data-search-clear>Сбросить поиск</button></li>`;

    if (q) {
      menuGrid.removeAttribute('aria-labelledby');
      menuGrid.setAttribute('aria-label', 'Результаты поиска');
      menuTabsEl.hidden = true;
      menuStatus.textContent = items.length
        ? `Найдено: ${items.length} ${plural(items.length, ['блюдо', 'блюда', 'блюд'])} по запросу «${q}»`
        : `По запросу «${q}» ничего не нашлось`;
    } else {
      const activeTab = menuTabsEl.querySelector(`#tab-${CSS.escape(activeCategory)}`);
      menuGrid.setAttribute('aria-labelledby', `tab-${activeCategory}`);
      menuGrid.removeAttribute('aria-label');
      menuTabsEl.hidden = false;
      const label = activeCategory === 'popular'
        ? 'Популярное'
        : (categoryMap.get(activeCategory)?.label || '');
      menuStatus.textContent = `${label} · ${items.length} ${plural(items.length, ['блюдо', 'блюда', 'блюд'])}`;
      if (activeTab) activeTab.setAttribute('aria-selected', 'true');
    }
    updateCarouselButtons();
  }

  function setCategory(id) {
    activeCategory = id;
    renderTabs();
    renderMenuGrid();
    const active = menuTabsEl.querySelector('.menu-tab[aria-selected="true"]');
    active?.focus({ preventScroll: true });
  }

  menuTabsEl.addEventListener('click', (e) => {
    const tab = e.target instanceof Element ? e.target.closest('.menu-tab') : null;
    if (!tab) return;
    setCategory(tab.id.replace('tab-', ''));
  });

  menuTabsEl.addEventListener('keydown', (e) => {
    const tabs = $$('.menu-tab', menuTabsEl);
    const current = document.activeElement;
    const index = tabs.indexOf(current);
    if (index === -1) return;
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
    else if (e.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
    else if (e.key === 'Home') next = tabs[0];
    else if (e.key === 'End') next = tabs[tabs.length - 1];
    else return;
    e.preventDefault();
    setCategory(next.id.replace('tab-', ''));
  });

  let searchTimer = 0;
  function applySearch(value) {
    searchQuery = value.trim();
    searchClear.hidden = !searchQuery;
    renderMenuGrid();
  }
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(searchInput.value), 140);
  });
  searchInput.addEventListener('search', () => applySearch(searchInput.value));

  function clearSearch() {
    searchInput.value = '';
    applySearch('');
    searchInput.focus();
  }
  searchClear.addEventListener('click', clearSearch);
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-search-clear]') : null;
    if (btn && !menuGrid.contains(btn)) clearSearch();
    else if (btn && menuGrid.contains(btn)) clearSearch();
  });

  /* ---------- product modal ---------- */
  function openProduct(id) {
    const item = itemMap.get(id);
    if (!item) return;
    productQty = 1;
    productInCartAtOpen = getQty(id);
    const cat = categoryMap.get(item.category);
    const badge = item.popular
      ? `<span class="dish-card__badge"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-star"></use></svg>Хит</span>`
      : '';
    const media = item.photo
      ? `<img src="${escapeHtml(item.photo)}" alt="${escapeHtml(item.title)}" width="700" height="700" decoding="async">`
      : `<span class="dish-card__art" aria-hidden="true"><svg class="icon" focusable="false"><use href="#cat-${cat?.icon || 'hot'}"></use></svg></span>`;

    productDialog.innerHTML =
      `<div class="product">` +
      `<button type="button" class="icon-btn product__close" data-close-dialog aria-label="Закрыть описание">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button>` +
      `<div class="product__media">${media}${badge}</div>` +
      `<div class="product__content">` +
      `<p class="product__kicker">${escapeHtml(cat?.label || '')}</p>` +
      `<h2 id="product-title" tabindex="-1">${escapeHtml(item.title)}</h2>` +
      `<p class="product__weight">${escapeHtml(item.weight || '')}</p>` +
      (item.desc
        ? `<p class="product__desc">${escapeHtml(item.desc)}</p>`
        : `<p class="product__desc product__desc--empty">Подробный состав уточняйте у официанта или по телефону ${PHONE_MAIN.text}.</p>`) +
      (productInCartAtOpen ? `<p class="product__in-cart">Уже в корзине: ${productInCartAtOpen} шт.</p>` : '') +
      `<div class="product__bottom">` +
      `<div class="product__price" data-product-total>${price(item.price)}</div>` +
      `<div class="product__controls">` +
      `<div class="qty-control" role="group" aria-label="Количество">` +
      `<div class="qty-control__stepper">` +
      `<button type="button" class="qty-control__step" data-product-dec aria-label="Уменьшить количество"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-minus"></use></svg></button>` +
      `<span class="qty-control__qty" data-product-qty aria-live="polite">1</span>` +
      `<button type="button" class="qty-control__step" data-product-inc aria-label="Увеличить количество"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-plus"></use></svg></button>` +
      `</div></div>` +
      `<button type="button" class="btn btn--primary" data-product-add>В корзину</button>` +
      `</div></div></div></div>`;

    openDialog(productDialog);
    productDialog.querySelector('#product-title')?.focus();
  }

  productDialog.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const item = productDialog.querySelector('[data-product-add]') ? getCurrentProduct() : null;
    if (!item) return;
    if (target.closest('[data-product-dec]')) {
      productQty = Math.max(1, productQty - 1);
      updateProductQty(item);
    } else if (target.closest('[data-product-inc]')) {
      productQty = Math.min(MAX_QTY, productQty + 1);
      updateProductQty(item);
    } else if (target.closest('[data-product-add]')) {
      addToCartFromProduct(item);
    }
  });

  function getCurrentProduct() {
    const title = productDialog.querySelector('#product-title')?.textContent;
    if (!title) return null;
    return allItems.find((it) => it.title === title) || null;
  }

  function updateProductQty(item) {
    productDialog.querySelector('[data-product-qty]').textContent = String(productQty);
    productDialog.querySelector('[data-product-total]').textContent = price(item.price * productQty);
  }

  function addToCartFromProduct(item) {
    for (let i = 0; i < productQty; i += 1) changeQty(item.id, 1);
    closeDialog(productDialog);
    showToast(productQty === 1
      ? `${item.title} — в корзине`
      : `${item.title} × ${productQty} — в корзине`);
  }

  document.addEventListener('click', (e) => {
    const opener = e.target instanceof Element ? e.target.closest('[data-open-item]') : null;
    if (!opener) return;
    openProduct(opener.dataset.openItem);
  });

  /* ---------- cart dialog ---------- */
  function cartItemHtml(entry) {
    const { item, qty } = entry;
    const cat = categoryMap.get(item.category);
    const thumb = item.photo
      ? `<img src="${escapeHtml(item.photo)}" alt="" width="64" height="64" loading="lazy" decoding="async">`
      : `<svg class="icon" aria-hidden="true" focusable="false"><use href="#cat-${cat?.icon || 'hot'}"></use></svg>`;
    const id = escapeHtml(item.id);
    return `<li class="cart-item">` +
      `<div class="cart-item__thumb" aria-hidden="true">${thumb}</div>` +
      `<div class="cart-item__info">` +
      `<p class="cart-item__title">${escapeHtml(item.title)}</p>` +
      `<p class="cart-item__meta">${escapeHtml(item.weight || '')}</p>` +
      `<div class="cart-item__bottom">` +
      `<div class="qty-control">${controlHtml(item.id)}</div>` +
      `<span class="cart-item__price">${price(item.price * qty)}</span>` +
      `</div></div>` +
      `<button type="button" class="cart-item__remove" data-remove data-id="${id}" aria-label="Удалить «${escapeHtml(item.title)}» из корзины">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-trash"></use></svg></button></li>`;
  }

  const methodNotes = {
    pickup: 'Самовывоз из ресторана: Оренбург, ул. 8 Марта, 40к7. Ежедневно 11:00–00:00.',
    delivery: 'Доставка — через Яндекс.Еду. Стоимость и время доставки уточняются при подтверждении заказа.',
  };

  function renderCartDialog() {
    const entries = cartItems();
    const subtotal = cartSubtotal();

    const body = entries.length
      ? `<ul class="cart-list">${entries.map(cartItemHtml).join('')}</ul>`
      : `<div class="cart-empty">` +
        `<span class="cart-empty__art" aria-hidden="true"><svg class="icon" focusable="false"><use href="#i-cart"></use></svg></span>` +
        `<h3 tabindex="-1">В корзине пока пусто</h3>` +
        `<p>Выберите блюда в меню — хинкали, супы и горячее ждут.</p>` +
        `<a class="btn btn--primary" href="#menu">Выбрать блюда</a></div>`;

    const foot = entries.length
      ? `<div class="cart-method">` +
        `<div class="segmented" role="group" aria-label="Способ получения">` +
        `<button type="button" data-method="pickup" aria-pressed="${uiMethod === 'pickup'}">Самовывоз</button>` +
        `<button type="button" data-method="delivery" aria-pressed="${uiMethod === 'delivery'}">Доставка</button>` +
        `</div>` +
        `<p class="method-note" data-method-note>${methodNotes[uiMethod]}</p></div>` +
        `<div class="cart-totals">` +
        `<div class="cart-total-row"><span>Товары</span><strong>${price(subtotal)}</strong></div>` +
        (uiMethod === 'delivery'
          ? `<div class="cart-total-row"><span>Доставка</span><strong>уточняется</strong></div>`
          : '') +
        `<div class="cart-total-row cart-total-row--grand"><span>Итого</span><strong>${price(subtotal)}</strong></div>` +
        `</div>` +
        `<button type="button" class="btn btn--gold" data-open-checkout>Оформить заказ</button>` +
        (LIVE_ORDERS
          ? `<p class="drawer__note">После оформления заказ уйдёт сотрудникам ресторана в Telegram. Подтвердим его по телефону ${PHONE_MAIN.text}.</p>`
          : `<p class="drawer__note">Это демо-прототип: заказ не отправляется в ресторан. Подтвердить его можно по телефону ${PHONE_MAIN.text}.</p>`)
      : '';

    cartDialog.innerHTML =
      `<div class="drawer__panel">` +
      `<div class="drawer__head">` +
      `<div><h2 class="drawer__title" id="cart-title" tabindex="-1">Корзина</h2>` +
      `<span class="drawer__count-label">${entries.length ? `${cartCount()} ${countText(cartCount())}` : 'пока пусто'}</span></div>` +
      `<button type="button" class="icon-btn" data-close-dialog aria-label="Закрыть корзину">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button></div>` +
      `<div class="drawer__body">${body}</div>` +
      (foot ? `<div class="drawer__foot">${foot}</div>` : '') +
      `</div>`;
  }

  function openCart() {
    renderCartDialog();
    openDialog(cartDialog);
    cartDialog.querySelector('#cart-title')?.focus();
  }

  cartDialog.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const methodBtn = target.closest('[data-method]');
    if (methodBtn) {
      uiMethod = methodBtn.dataset.method;
      renderCartDialog();
      cartDialog.querySelector(`[data-method="${uiMethod}"]`)?.focus();
      return;
    }
    const removeBtn = target.closest('[data-remove]');
    if (removeBtn) {
      const id = removeBtn.dataset.id;
      const item = itemMap.get(id);
      delete cart[id];
      saveCart();
      syncCartUI();
      if (item) announce(`${item.title}: удалено из корзины`);
    }
  });

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-open-cart]') : null;
    if (!btn) return;
    openCart();
  });

  /* ---------- checkout ---------- */
  function checkoutSummaryHtml() {
    const subtotal = cartSubtotal();
    const listHtml = cartItems().map(({ item, qty }) =>
      `<li class="summary-item"><span>${escapeHtml(item.title)} <span class="qty-note">× ${qty}</span></span><strong>${price(item.price * qty)}</strong></li>`
    ).join('');
    return `<aside class="checkout__summary" aria-label="Состав заказа">` +
      `<h3>Ваш заказ</h3>` +
      `<ul class="summary-list">${listHtml}</ul>` +
      `<dl class="summary-totals">` +
      `<div class="cart-total-row"><span>Товары</span><strong>${price(subtotal)}</strong></div>` +
      (uiMethod === 'delivery'
        ? `<div class="cart-total-row"><span>Доставка</span><strong>уточняется</strong></div>`
        : '') +
      `<div class="cart-total-row cart-total-row--grand"><span>Итого</span><strong>${price(subtotal)}</strong></div>` +
      `</dl>` +
      `<p class="summary-note">Состав и суммы — из корзины. Цены доставки подтверждает сервис Яндекс.Еды.</p>` +
      `</aside>`;
  }

  function renderCheckout() {
    const entries = cartItems();
    if (!entries.length) { showToast('Корзина пуста'); return; }
    orderPlaced = false;
    const subtotal = cartSubtotal();

    checkoutDialog.innerHTML =
      `<div class="modal__panel">` +
      `<div class="modal__head">` +
      `<div><h2 id="checkout-title" tabindex="-1">Оформление заказа</h2>` +
      `<p>Осталось указать контакты и способ получения.</p></div>` +
      `<button type="button" class="icon-btn" data-close-dialog aria-label="Закрыть оформление">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button></div>` +
      `<div class="modal__body modal__body--flush">` +
      `<form class="checkout" id="checkout-form" novalidate>` +
      `<div class="checkout__form">` +
      `<fieldset class="form-section">` +
      `<legend>Как получить</legend>` +
      `<div class="segmented" role="group" aria-label="Способ получения" data-method-toggle>` +
      `<button type="button" data-method="pickup" aria-pressed="${uiMethod === 'pickup'}">Самовывоз</button>` +
      `<button type="button" data-method="delivery" aria-pressed="${uiMethod === 'delivery'}">Доставка</button></div>` +
      `<p class="method-note" data-method-note>${methodNotes[uiMethod]}</p></fieldset>` +
      `<fieldset class="form-section">` +
      `<legend>Контакты</legend>` +
      `<div class="form-grid">` +
      `<div class="field"><label for="checkout-name">Имя</label>` +
      `<input id="checkout-name" name="name" type="text" autocomplete="given-name" placeholder="Как к вам обращаться" aria-describedby="checkout-name-error">` +
      `<p class="field__error" id="checkout-name-error" hidden></p></div>` +
      `<div class="field"><label for="checkout-phone">Телефон</label>` +
      `<input id="checkout-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="+7 (___) ___-__-__" aria-describedby="checkout-phone-error" data-phone>` +
      `<p class="field__error" id="checkout-phone-error" hidden></p></div></div>` +
      `<div class="field" data-delivery-field hidden><label for="checkout-address">Адрес доставки</label>` +
      `<input id="checkout-address" name="address" type="text" autocomplete="street-address" placeholder="Улица, дом, квартира" aria-describedby="checkout-address-error">` +
      `<p class="field__error" id="checkout-address-error" hidden></p></div>` +
      `<div class="field"><label for="checkout-comment">Комментарий <span class="field__optional">— необязательно</span></label>` +
      `<textarea id="checkout-comment" name="comment" rows="3" placeholder="Пожелания к заказу"></textarea></div>` +
      `</fieldset>` +
      `<fieldset class="form-section">` +
      `<legend>Когда</legend>` +
      `<div class="segmented" role="group" aria-label="Время получения" data-time-toggle>` +
      `<button type="button" data-time="asap" aria-pressed="true">Как можно скорее</button>` +
      `<button type="button" data-time="later" aria-pressed="false">К времени</button></div>` +
      `<div class="field" data-time-field hidden><label for="checkout-time">Время</label>` +
      `<input id="checkout-time" name="time" type="time" aria-describedby="checkout-time-error">` +
      `<p class="field__error" id="checkout-time-error" hidden></p></div></fieldset>` +
      `<fieldset class="form-section">` +
      `<legend>Оплата</legend>` +
      `<div class="segmented" role="group" aria-label="Способ оплаты" data-payment-toggle>` +
      `<button type="button" data-payment="card" aria-pressed="true">Картой при получении</button>` +
      `<button type="button" data-payment="cash" aria-pressed="false">Наличными</button></div></fieldset>` +
      `<div class="hp-field" hidden aria-hidden="true"><label for="checkout-website">Не заполняйте это поле</label><input id="checkout-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>` +
      `<p class="form-error" data-form-error role="alert" tabindex="-1" hidden></p>` +
      `<button type="submit" class="btn btn--primary checkout__submit">Подтвердить заказ · <span data-checkout-total>${price(subtotal)}</span></button>` +
      (LIVE_ORDERS
        ? `<p class="form-note">После отправки заказ получит сотрудник ресторана в Telegram — он позвонит для подтверждения.</p>`
        : `<p class="form-note">Это демо-режим: заказ не отправится в ресторан. Мы покажем номер и состав, а подтвердить его можно по телефону ${PHONE_MAIN.text}.</p>`) +
      `</div>` +
      checkoutSummaryHtml() +
      `</form></div></div>`;

    syncCheckoutMethodUI();
    openDialog(checkoutDialog);
    checkoutDialog.querySelector('#checkout-title')?.focus();
  }

  function syncCheckoutMethodUI() {
    const delivery = uiMethod === 'delivery';
    const field = checkoutDialog.querySelector('[data-delivery-field]');
    if (field) field.hidden = !delivery;
    const note = checkoutDialog.querySelector('[data-method-note]');
    if (note) note.textContent = methodNotes[uiMethod];
    $$('[data-method]', checkoutDialog).forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.method === uiMethod));
    });
    // Сводка и корзина позади должны соответствовать выбранному способу.
    const aside = checkoutDialog.querySelector('.checkout__summary');
    if (aside) aside.outerHTML = checkoutSummaryHtml();
    if (cartDialog.open) renderCartDialog();
  }

  checkoutDialog.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const methodBtn = target.closest('[data-method-toggle] [data-method]');
    if (methodBtn) { uiMethod = methodBtn.dataset.method; syncCheckoutMethodUI(); return; }
    const timeBtn = target.closest('[data-time-toggle] [data-time]');
    if (timeBtn) {
      const isLater = timeBtn.dataset.time === 'later';
      $$('[data-time]', checkoutDialog).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.time === timeBtn.dataset.time)));
      const f = checkoutDialog.querySelector('[data-time-field]');
      if (f) f.hidden = !isLater;
      return;
    }
    const payBtn = target.closest('[data-payment-toggle] [data-payment]');
    if (payBtn) {
      $$('[data-payment]', checkoutDialog).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.payment === payBtn.dataset.payment)));
    }
  });

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-open-checkout]') : null;
    if (!btn) return;
    renderCheckout();
  });

  // Телефон: мягкое форматирование +7 (XXX) XXX-XX-XX
  function formatPhone(value) {
    let digits = value.replace(/\D/g, '');
    if (digits.startsWith('8')) digits = `7${digits.slice(1)}`;
    if (digits && !digits.startsWith('7')) digits = `7${digits}`;
    digits = digits.slice(0, 11);
    const rest = digits.slice(1);
    let out = '+7';
    if (rest.length > 0) out += ` (${rest.slice(0, 3)}`;
    if (rest.length >= 3) out += ')';
    if (rest.length > 3) out += ` ${rest.slice(3, 6)}`;
    if (rest.length > 6) out += `-${rest.slice(6, 8)}`;
    if (rest.length > 8) out += `-${rest.slice(8, 10)}`;
    return out;
  }
  document.addEventListener('input', (e) => {
    const input = e.target instanceof Element ? e.target.closest('[data-phone]') : null;
    if (!input) return;
    const formatted = formatPhone(input.value);
    if (formatted !== input.value) input.value = formatted;
  });

  function setFieldError(input, message) {
    const field = input.closest('.field');
    if (!field) return;
    const error = field.querySelector('.field__error');
    if (message) {
      field.classList.add('is-invalid');
      input.setAttribute('aria-invalid', 'true');
      if (error) { error.textContent = message; error.hidden = false; }
    } else {
      field.classList.remove('is-invalid');
      input.removeAttribute('aria-invalid');
      if (error) { error.textContent = ''; error.hidden = true; }
    }
  }

  function validateCheckout(form) {
    let firstInvalid = null;
    const fail = (input, msg) => {
      setFieldError(input, msg);
      if (!firstInvalid) firstInvalid = input;
    };

    const name = form.querySelector('#checkout-name');
    if (!name.value.trim()) fail(name, 'Укажите, как к вам обращаться');
    else setFieldError(name, '');

    const phone = form.querySelector('#checkout-phone');
    const digits = phone.value.replace(/\D/g, '');
    if (digits.length < 11) fail(phone, 'Введите номер полностью: +7 (XXX) XXX-XX-XX');
    else setFieldError(phone, '');

    const address = form.querySelector('#checkout-address');
    if (uiMethod === 'delivery' && !address.value.trim()) fail(address, 'Укажите адрес доставки');
    else setFieldError(address, '');

    const time = form.querySelector('#checkout-time');
    const timeField = form.querySelector('[data-time-field]');
    if (timeField && !timeField.hidden && !time.value) fail(time, 'Выберите время');
    else setFieldError(time, '');

    firstInvalid?.focus();
    return !firstInvalid;
  }

  document.addEventListener('submit', async (e) => {
    if (!(e.target instanceof Element) || e.target.id !== 'checkout-form') return;
    const form = e.target;
    e.preventDefault();
    if (form.dataset.sending === '1') return;
    if (!validateCheckout(form)) return;

    const entries = cartItems();
    if (!entries.length) { showToast('Корзина пуста'); return; }
    const subtotal = cartSubtotal();
    const number = `СС-${Math.floor(1000 + Math.random() * 9000)}`;
    const timeField = form.querySelector('[data-time-field]');
    const timeMode = timeField && timeField.hidden === false ? 'later' : 'asap';
    const timeValue = form.querySelector('#checkout-time').value;
    const payment = form.querySelector('[data-payment][aria-pressed="true"]')?.dataset.payment === 'cash' ? 'cash' : 'card';
    const name = form.querySelector('#checkout-name').value.trim();
    const phone = form.querySelector('#checkout-phone').value.trim();
    const address = uiMethod === 'delivery' ? form.querySelector('#checkout-address').value.trim() : '';
    const comment = form.querySelector('#checkout-comment').value.trim();

    lastOrder = {
      number,
      method: uiMethod,
      time: timeMode === 'later' ? `к ${timeValue}` : 'как можно скорее',
      payment: payment === 'cash' ? 'наличными' : 'картой при получении',
      name,
      phone,
      address,
      comment,
      items: entries.map(({ item, qty }) => ({ title: item.title, qty, sum: item.price * qty })),
      subtotal,
    };

    if (LIVE_ORDERS) {
      const submitBtn = form.querySelector('.checkout__submit');
      const errorEl = form.querySelector('[data-form-error]');
      form.dataset.sending = '1';
      setBusy(submitBtn, true, 'Отправляем заказ…');
      if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
      try {
        await postToRestaurant({
          type: 'order',
          number,
          method: uiMethod,
          timeMode,
          time: timeMode === 'later' ? timeValue : '',
          payment,
          name,
          phone,
          address,
          comment,
          items: entries.map(({ item, qty }) => ({ title: item.title, qty, price: item.price })),
          website: form.querySelector('input[name="website"]')?.value || '',
        });
      } catch (err) {
        form.dataset.sending = '';
        setBusy(submitBtn, false);
        const message = `Не удалось отправить заказ. Проверьте интернет и попробуйте ещё раз или позвоните нам: ${PHONE_MAIN.text}.`;
        if (errorEl) { errorEl.textContent = message; errorEl.hidden = false; errorEl.focus?.(); }
        showToast('Заказ не отправлен');
        return;
      }
      form.dataset.sending = '';
      setBusy(submitBtn, false);
    }

    orderPlaced = true;
    // Корзина очищается, шторка позади закрывается — success-экран остаётся поверх.
    cart = {};
    saveCart();
    syncCartUI();
    renderCheckoutSuccess();
    announce(LIVE_ORDERS
      ? `Заказ ${number} отправлен в ресторан. Сотрудники свяжутся с вами для подтверждения.`
      : `Заказ ${number} собран. Это демо-режим, заказ не отправлен в ресторан.`);
  });

  function orderText(order) {
    const lines = [];
    lines.push(`Заказ ${order.number} — «Съели сумели»${LIVE_ORDERS ? '' : ' (демо)'}`);
    lines.push(`Получение: ${order.method === 'delivery' ? `доставка, ${order.address}` : 'самовывоз'}`);
    lines.push(`Время: ${order.time}; оплата ${order.payment}`);
    lines.push(`${order.name}, ${order.phone}`);
    if (order.comment) lines.push(`Комментарий: ${order.comment}`);
    lines.push('Состав:');
    for (const it of order.items) lines.push(`— ${it.title} × ${it.qty} = ${price(it.sum)}`);
    lines.push(`Итого: ${price(order.subtotal)} (без доставки)`);
    return lines.join('\n');
  }

  function renderCheckoutSuccess() {
    const order = lastOrder;
    checkoutDialog.innerHTML =
      `<div class="modal__panel">` +
      `<div class="order-success">` +
      `<button type="button" class="icon-btn order-success__close" data-close-dialog aria-label="Закрыть">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button>` +
      `<span class="order-success__icon" aria-hidden="true"><svg class="icon" focusable="false"><use href="#i-check"></use></svg></span>` +
      `<h2 id="checkout-title" tabindex="-1">Заказ №${order.number} ${LIVE_ORDERS ? 'отправлен' : 'собран'}</h2>` +
      (LIVE_ORDERS
        ? `<p class="order-success__meta">Заказ отправлен сотрудникам ресторана в Telegram. Мы позвоним вам для подтверждения.</p>`
        : `<p class="order-success__meta">Это демо-режим: заказ не отправлен в ресторан. Чтобы подтвердить его, позвоните нам — номер и состав можно скопировать.</p>`) +
      `<div class="order-success__box"><dl>` +
      `<div class="order-success__row"><dt>Получение</dt><dd>${order.method === 'delivery' ? `доставка · ${escapeHtml(order.address)}` : 'самовывоз'}</dd></div>` +
      `<div class="order-success__row"><dt>Время</dt><dd>${escapeHtml(order.time)}</dd></div>` +
      `<div class="order-success__row"><dt>Оплата</dt><dd>${escapeHtml(order.payment)}</dd></div>` +
      `<div class="order-success__row"><dt>Контакт</dt><dd>${escapeHtml(order.name)}, ${escapeHtml(order.phone)}</dd></div>` +
      `<div class="order-success__row"><dt>Итого</dt><dd>${price(order.subtotal)}${order.method === 'delivery' ? ' + доставка' : ''}</dd></div>` +
      `</dl></div>` +
      `<div class="order-success__actions">` +
      `<a class="btn btn--gold" href="tel:${PHONE_MAIN.tel}"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-phone"></use></svg>Позвонить</a>` +
      `<button type="button" class="btn btn--outline" data-copy-order>Скопировать заказ</button>` +
      `<button type="button" class="btn btn--ghost" data-close-dialog>Закрыть</button>` +
      `</div>` +
      `<p class="order-success__note">Состав: ${order.items.map((it) => `${escapeHtml(it.title)} × ${it.qty}`).join('; ')}.</p>` +
      `</div></div>`;

    checkoutDialog.querySelector('#checkout-title')?.focus();
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-copy-order]') : null;
    if (!btn || !lastOrder) return;
    const text = orderText(lastOrder);
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (err) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        ta.remove();
      } catch (err2) { copied = false; }
    }
    btn.textContent = copied ? 'Скопировано ✓' : 'Не удалось скопировать';
    setTimeout(() => { btn.textContent = 'Скопировать заказ'; }, 2200);
  });

  /* ---------- booking ---------- */
  const BOOKING_TIMES = (() => {
    const out = [];
    for (let h = 11; h <= 23; h += 1) {
      out.push(`${String(h).padStart(2, '0')}:00`);
      if (h !== 23) out.push(`${String(h).padStart(2, '0')}:30`);
    }
    return out;
  })();

  function renderBooking() {
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const timeOptions = BOOKING_TIMES.map((t) => `<option value="${t}">${t}</option>`).join('');
    const guestsOptions = [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
      `<option value="${n}" ${n === 2 ? 'selected' : ''}>${n} ${plural(n, ['гость', 'гостя', 'гостей'])}</option>`
    ).join('');

    bookingDialog.innerHTML =
      `<div class="modal__panel">` +
      `<div class="modal__head">` +
      `<div><h2 id="booking-title" tabindex="-1">Забронировать стол</h2>` +
      (LIVE_ORDERS
        ? `<p>Оставьте заявку — она придёт сотрудникам ресторана, и мы перезвоним для подтверждения.</p></div>`
        : `<p>Оставьте заявку — в демо-режиме она не отправляется, но покажет, как будет работать форма.</p></div>`) +
      `<button type="button" class="icon-btn" data-close-dialog aria-label="Закрыть бронирование">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button></div>` +
      `<div class="modal__body">` +
      `<form class="form-section" id="booking-form" novalidate style="gap:16px">` +
      `<div class="form-grid">` +
      `<div class="field"><label for="booking-name">Имя</label>` +
      `<input id="booking-name" name="name" type="text" autocomplete="given-name" placeholder="Как к вам обращаться" aria-describedby="booking-name-error">` +
      `<p class="field__error" id="booking-name-error" hidden></p></div>` +
      `<div class="field"><label for="booking-phone">Телефон</label>` +
      `<input id="booking-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="+7 (___) ___-__-__" aria-describedby="booking-phone-error" data-phone>` +
      `<p class="field__error" id="booking-phone-error" hidden></p></div></div>` +
      `<div class="form-grid">` +
      `<div class="field"><label for="booking-date">Дата</label>` +
      `<input id="booking-date" name="date" type="date" min="${iso}" aria-describedby="booking-date-error">` +
      `<p class="field__error" id="booking-date-error" hidden></p></div>` +
      `<div class="field"><label for="booking-time">Время</label>` +
      `<select id="booking-time" name="time" aria-describedby="booking-time-error">` +
      `<option value="" selected>Выберите время</option>${timeOptions}</select>` +
      `<p class="field__error" id="booking-time-error" hidden></p></div></div>` +
      `<div class="field"><label for="booking-guests">Гостей</label>` +
      `<select id="booking-guests" name="guests">${guestsOptions}` +
      `<option value="9+">9 и больше</option></select></div>` +
      `<div class="field"><label for="booking-comment">Пожелания <span class="field__optional">— необязательно</span></label>` +
      `<textarea id="booking-comment" name="comment" rows="3" placeholder="Например, стол у окна или детский стул"></textarea></div>` +
      `<div class="hp-field" hidden aria-hidden="true"><label for="booking-website">Не заполняйте это поле</label><input id="booking-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>` +
      `<p class="form-error" data-form-error role="alert" tabindex="-1" hidden></p>` +
      `<button type="submit" class="btn btn--primary">Отправить заявку</button>` +
      (LIVE_ORDERS
        ? `<p class="form-note">Заявка придёт сотрудникам в Telegram. Стол подтвердим по телефону ${PHONE_MAIN.text}.</p>`
        : `<p class="form-note">Это демо-режим: заявка не уходит в ресторан. Чтобы забронировать стол, позвоните: ${PHONE_MAIN.text}.</p>`) +
      `</form></div></div>`;

    openDialog(bookingDialog);
    bookingDialog.querySelector('#booking-title')?.focus();
  }

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-open-booking]') : null;
    if (!btn) return;
    if (mobileNav.open) mobileNav.close();
    renderBooking();
  });

  document.addEventListener('submit', async (e) => {
    if (!(e.target instanceof Element) || e.target.id !== 'booking-form') return;
    const form = e.target;
    e.preventDefault();
    if (form.dataset.sending === '1') return;
    let firstInvalid = null;
    const fail = (input, msg) => { setFieldError(input, msg); if (!firstInvalid) firstInvalid = input; };

    const name = form.querySelector('#booking-name');
    if (!name.value.trim()) fail(name, 'Укажите имя'); else setFieldError(name, '');

    const phone = form.querySelector('#booking-phone');
    if (phone.value.replace(/\D/g, '').length < 11) fail(phone, 'Введите номер полностью'); else setFieldError(phone, '');

    const date = form.querySelector('#booking-date');
    if (!date.value) fail(date, 'Выберите дату');
    else {
      const chosen = new Date(`${date.value}T23:59`);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (chosen < today) fail(date, 'Дата уже прошла'); else setFieldError(date, '');
    }

    const time = form.querySelector('#booking-time');
    if (!time.value) fail(time, 'Выберите время'); else setFieldError(time, '');

    if (firstInvalid) { firstInvalid.focus(); return; }

    const guests = form.querySelector('#booking-guests').value;
    const dateValue = date.value;
    const timeValue = time.value;
    const nameValue = name.value.trim();
    const phoneValue = phone.value.trim();
    const commentValue = form.querySelector('#booking-comment').value.trim();

    if (LIVE_ORDERS) {
      const submitBtn = form.querySelector('button[type="submit"]');
      const errorEl = form.querySelector('[data-form-error]');
      form.dataset.sending = '1';
      setBusy(submitBtn, true, 'Отправляем заявку…');
      if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
      try {
        await postToRestaurant({
          type: 'booking',
          date: dateValue,
          time: timeValue,
          guests,
          name: nameValue,
          phone: phoneValue,
          comment: commentValue,
          website: form.querySelector('input[name="website"]')?.value || '',
        });
      } catch (err) {
        form.dataset.sending = '';
        setBusy(submitBtn, false);
        const message = `Не удалось отправить заявку. Проверьте интернет и попробуйте ещё раз или позвоните нам: ${PHONE_MAIN.text}.`;
        if (errorEl) { errorEl.textContent = message; errorEl.hidden = false; errorEl.focus?.(); }
        showToast('Заявка не отправлена');
        return;
      }
      form.dataset.sending = '';
      setBusy(submitBtn, false);
    }

    const [year, month, day] = dateValue.split('-');
    const dateDisplay = `${day}.${month}.${year}`;

    bookingDialog.innerHTML =
      `<div class="modal__panel">` +
      `<div class="order-success">` +
      `<button type="button" class="icon-btn order-success__close" data-close-dialog aria-label="Закрыть">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button>` +
      `<span class="order-success__icon" aria-hidden="true"><svg class="icon" focusable="false"><use href="#i-check"></use></svg></span>` +
      `<h2 id="booking-title" tabindex="-1">${LIVE_ORDERS ? 'Заявка на бронь отправлена' : 'Заявка на бронь собрана'}</h2>` +
      (LIVE_ORDERS
        ? `<p class="order-success__meta">Заявка отправлена сотрудникам ресторана в Telegram. Мы перезвоним вам для подтверждения.</p>`
        : `<p class="order-success__meta">Это демо-режим: заявка не отправлена в ресторан. Позвоните, чтобы подтвердить стол.</p>`) +
      `<div class="order-success__box"><dl>` +
      `<div class="order-success__row"><dt>Дата и время</dt><dd>${escapeHtml(dateDisplay)}, ${escapeHtml(timeValue)}</dd></div>` +
      `<div class="order-success__row"><dt>Гостей</dt><dd>${escapeHtml(guests)}</dd></div>` +
      `<div class="order-success__row"><dt>Контакт</dt><dd>${escapeHtml(nameValue)}, ${escapeHtml(phoneValue)}</dd></div>` +
      `</dl></div>` +
      `<div class="order-success__actions">` +
      `<a class="btn btn--gold" href="tel:${PHONE_MAIN.tel}"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-phone"></use></svg>Позвонить</a>` +
      `<button type="button" class="btn btn--ghost" data-close-dialog>Закрыть</button>` +
      `</div>` +
      `</div></div>`;

    bookingDialog.querySelector('#booking-title')?.focus();
    announce(LIVE_ORDERS ? 'Заявка на бронь отправлена в ресторан.' : 'Заявка на бронь собрана. Это демо-режим.');
  });

  /* ---------- lightbox ---------- */
  function collectGallery() {
    galleryItems = $$('#gallery-grid [data-gallery]').map((btn) => ({
      src: btn.dataset.src,
      caption: btn.dataset.caption || '',
      alt: btn.dataset.alt || '',
    }));
  }

  function renderLightbox() {
    const data = galleryItems[galleryIndex];
    if (!data) return;
    lightboxDialog.innerHTML =
      `<button type="button" class="icon-btn lightbox__close" data-close-dialog aria-label="Закрыть просмотр">` +
      `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-close"></use></svg></button>` +
      (galleryItems.length > 1
        ? `<button type="button" class="icon-btn lightbox__nav lightbox__nav--prev" data-lightbox-prev aria-label="Предыдущее фото">` +
          `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-chevron-left"></use></svg></button>` +
          `<button type="button" class="icon-btn lightbox__nav lightbox__nav--next" data-lightbox-next aria-label="Следующее фото">` +
          `<svg class="icon" aria-hidden="true" focusable="false"><use href="#i-chevron-right"></use></svg></button>`
        : '') +
      `<div class="lightbox__stage">` +
      `<figure class="lightbox__figure">` +
      `<img class="lightbox__img" src="${escapeHtml(data.src)}" alt="${escapeHtml(data.alt)}" decoding="async">` +
      `<figcaption class="lightbox__caption">${escapeHtml(data.caption)}</figcaption>` +
      `</figure>` +
      `<p class="lightbox__count">${galleryIndex + 1} / ${galleryItems.length}</p>` +
      `</div>`;
  }

  function openLightbox(index) {
    if (!galleryItems.length) collectGallery();
    if (!galleryItems.length) return;
    galleryIndex = ((index % galleryItems.length) + galleryItems.length) % galleryItems.length;
    renderLightbox();
    openDialog(lightboxDialog);
  }

  function stepLightbox(dir) {
    galleryIndex = ((galleryIndex + dir) % galleryItems.length + galleryItems.length) % galleryItems.length;
    renderLightbox();
  }

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-gallery]') : null;
    if (!btn) return;
    const all = $$('#gallery-grid [data-gallery]');
    openLightbox(all.indexOf(btn));
  });
  lightboxDialog.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    if (target.closest('[data-lightbox-prev]')) stepLightbox(-1);
    else if (target.closest('[data-lightbox-next]')) stepLightbox(1);
  });
  lightboxDialog.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') stepLightbox(-1);
    else if (e.key === 'ArrowRight') stepLightbox(1);
  });

  /* ---------- header: scroll state + nav highlight ---------- */
  function onScroll() {
    headerEl.classList.toggle('is-scrolled', window.scrollY > 8);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const navLinks = $$('.nav a');
  const spySections = navLinks
    .map((a) => document.querySelector(a.getAttribute('href')))
    .filter(Boolean);

  let spyTick = false;
  function updateSpy() {
    spyTick = false;
    const fromTop = window.scrollY + 140;
    let currentId = null;
    for (const section of spySections) {
      if (section.offsetTop <= fromTop) currentId = section.id;
    }
    navLinks.forEach((a) => {
      const isActive = a.getAttribute('href') === `#${currentId}`;
      if (isActive) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  }
  window.addEventListener('scroll', () => {
    if (!spyTick) { spyTick = true; requestAnimationFrame(updateSpy); }
  }, { passive: true });

  /* ---------- mobile nav ---------- */
  menuToggleBtn.addEventListener('click', () => {
    openDialog(mobileNav);
    menuToggleBtn.setAttribute('aria-expanded', 'true');
    mobileNav.querySelector('[data-close-dialog]')?.focus();
  });

  /* ---------- init ---------- */
  $$('[data-menu-count]').forEach((el) => { el.textContent = String(allItems.length); });
  if (LIVE_ORDERS) {
    const footerNote = $('#footer-demo');
    if (footerNote) {
      footerNote.textContent = 'Заказы и заявки на бронь приходят сотрудникам ресторана в Telegram; подтверждение — по телефону. Данные и фотографии — из открытых источников: Яндекс Карты и Яндекс.Еда (декабрь 2026).';
    }
  }
  renderTabs();
  renderMenuGrid();
  renderHits();
  syncControls();
  syncCartUI();
  updateCarouselButtons();
})();
