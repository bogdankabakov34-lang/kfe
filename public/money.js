// ============================================================================
//  Интерфейс монетизации: Pro-подписка, рекламный кабинет, донаты,
//  отчёт по доходам для владельца платформы.
//
//  Файл подключается после app.js и использует его глобальные переменные
//  (currentUser, escapeHtml). Всё общение с сервером — через JSON API.
// ============================================================================

(function () {
    const state = {
        config: null,
        user: null,
        campaigns: [],
        tips: null,
        stats: null
    };

    const fmt = cents => (Number(cents || 0) / 100).toLocaleString('ru-RU', {
        maximumFractionDigits: 0
    }) + ' ₽';

    const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value ?? '')) : String(value ?? ''));

    async function loadUser() {
        try { state.user = await api('/api/me'); }
        catch { state.user = null; }
        return state.user;
    }

    function isProActive() {
        return !!(state.user && state.user.pro && state.user.pro.active);
    }

    async function api(path, options = {}) {
        const res = await fetch(path, {
            method: options.method || 'GET',
            headers: options.body ? { 'Content-Type': 'application/json' } : {},
            body: options.body ? JSON.stringify(options.body) : undefined
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Ошибка запроса (${res.status})`);
        return data;
    }

    // --- Уведомления ---
    function toast(message, kind = 'info') {
        let host = document.getElementById('monToasts');
        if (!host) {
            host = document.createElement('div');
            host.id = 'monToasts';
            host.className = 'mon-toasts';
            document.body.appendChild(host);
        }
        const item = document.createElement('div');
        item.className = `mon-toast mon-toast-${kind}`;
        item.textContent = message;
        host.appendChild(item);
        setTimeout(() => item.classList.add('mon-toast-hide'), 3200);
        setTimeout(() => item.remove(), 3800);
    }

    function updateProBadge() {
        const badge = document.getElementById('proBadge');
        if (!badge) return;
        badge.style.display = isProActive() ? 'inline-block' : 'none';
    }

    // --- Возврат со страницы оплаты (?paid=ID) ---
    async function handleReturnFromPayment() {
        const params = new URLSearchParams(location.search);
        const paymentId = params.get('paid');
        if (!paymentId) return;
        history.replaceState({}, '', location.pathname);

        // Платёж в реальном эквайринге подтверждается webhook'ом, поэтому
        // статус опрашиваем несколько раз, а не полагаемся на редирект.
        for (let attempt = 0; attempt < 8; attempt++) {
            try {
                const payment = await api(`/api/billing/payments/${paymentId}`);
                if (payment.status === 'succeeded') {
                    toast('Оплата прошла успешно', 'success');
                    await refreshAccount();
                    return;
                }
                if (payment.status === 'canceled') {
                    toast('Платёж отменён', 'error');
                    return;
                }
            } catch { /* платёж мог ещё не появиться */ }
            await new Promise(r => setTimeout(r, 1500));
        }
        toast('Платёж ещё обрабатывается, обновите страницу через минуту');
    }

    async function refreshAccount() {
        await loadUser();
        updateProBadge();
        await renderMoney();
        loadSidebarAd();
        // app.js объявляет loadFeed как function declaration — она доступна глобально
        if (typeof window.loadFeed === 'function') await window.loadFeed();
    }

    // --- Реклама: карточка в ленте ---
    function adCardHtml(ad, extraClass) {
        return `
            <div class="mon-ad-card ${extraClass || ''}">
                <div class="mon-ad-top">
                    <span class="mon-ad-label"><i class="fas fa-bullhorn"></i> Реклама</span>
                    <button class="mon-ad-close" title="Скрыть">×</button>
                </div>
                ${ad.image ? `<img class="mon-ad-img" src="${esc(ad.image)}" alt="">` : ''}
                <div class="mon-ad-title">${esc(ad.title)}</div>
                <div class="mon-ad-body">${esc(ad.body)}</div>
                <button class="mon-ad-cta" data-ad-id="${ad.id}">
                    ${ad.link ? 'Перейти' : 'Подробнее'} <i class="fas fa-arrow-right"></i>
                </button>
            </div>
        `;
    }

    function bindAdCard(card, ad) {
        const cta = card.querySelector('.mon-ad-cta');
        const close = card.querySelector('.mon-ad-close');
        if (cta) {
            cta.addEventListener('click', async () => {
                try {
                    const result = await api(`/api/ads/${ad.id}/click`, {
                        method: 'POST',
                        body: { slot: ad.slot || 'feed' }
                    });
                    if (result.link) {
                        window.open(result.link, '_blank', 'noopener');
                    } else {
                        toast('Это объявление без ссылки');
                    }
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        }
        if (close) close.addEventListener('click', () => card.remove());
    }

    async function insertFeedAd(container) {
        if (!container) return;
        if (!state.user) await loadUser();
        if (!state.user || isProActive()) return;
        try {
            const { ad } = await api('/api/ads/serve?slot=feed');
            if (!ad) return;
            ad.slot = 'feed';
            const wrapper = document.createElement('div');
            wrapper.className = 'card mon-ad-feed';
            wrapper.innerHTML = adCardHtml(ad);
            bindAdCard(wrapper, ad);
            const posts = container.querySelectorAll('.post-card');
            if (posts.length > 1) posts[1].after(wrapper);
            else container.prepend(wrapper);
        } catch { /* реклама не критична для работы ленты */ }
    }

    async function loadSidebarAd() {
        const host = document.getElementById('sidebarAd');
        if (!host) return;
        host.innerHTML = '';
        if (!state.user) await loadUser();
        if (!state.user || isProActive()) return;
        try {
            const { ad } = await api('/api/ads/serve?slot=sidebar');
            if (!ad) return;
            ad.slot = 'sidebar';
            const card = document.createElement('div');
            card.className = 'card mon-ad-side';
            card.innerHTML = adCardHtml(ad, 'mon-ad-compact');
            bindAdCard(card, ad);
            host.appendChild(card);
        } catch { /* ignore */ }
    }

    // --- Донаты ---
    function openTipModal(toUserId, postId, name) {
        if (!state.user) {
            toast('Войдите, чтобы поддержать автора', 'error');
            return;
        }
        if (Number(toUserId) === Number(state.user.id)) {
            toast('Себе донатить нельзя');
            return;
        }
        const presets = [5000, 10000, 30000, 50000];
        const modal = document.createElement('div');
        modal.className = 'modal mon-tip-modal';
        modal.style.display = 'flex';
        modal.innerHTML = `
            <div class="modal-content mon-tip-content">
                <span class="close">&times;</span>
                <h3><i class="fas fa-hand-holding-heart"></i> Поддержать автора</h3>
                <p class="mon-muted">${esc(name || 'Автор')} получит сумму за вычетом
                    комиссии платформы ${state.config ? state.config.tips.feePercent : 10}%.</p>
                <div class="mon-tip-presets">
                    ${presets.map(v => `<button class="mon-tip-preset" data-amount="${v}">${fmt(v)}</button>`).join('')}
                </div>
                <input type="number" id="tipAmount" min="${state.config ? state.config.tips.min / 100 : 50}"
                       step="10" placeholder="Своя сумма, ₽">
                <button class="btn-primary" id="tipSubmit">Отправить</button>
                <div class="mon-muted" id="tipStatus"></div>
            </div>
        `;
        document.body.appendChild(modal);

        const close = () => modal.remove();
        modal.querySelector('.close').addEventListener('click', close);
        modal.addEventListener('click', e => { if (e.target === modal) close(); });

        const amountInput = modal.querySelector('#tipAmount');
        modal.querySelectorAll('.mon-tip-preset').forEach(btn => {
            btn.addEventListener('click', () => {
                modal.querySelectorAll('.mon-tip-preset').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                amountInput.value = Number(btn.dataset.amount) / 100;
            });
        });

        modal.querySelector('#tipSubmit').addEventListener('click', async () => {
            const status = modal.querySelector('#tipStatus');
            const rub = Number(amountInput.value);
            if (!Number.isFinite(rub) || rub <= 0) {
                status.textContent = 'Укажите сумму';
                return;
            }
            try {
                const result = await api('/api/tips', {
                    method: 'POST',
                    body: { to_user_id: toUserId, post_id: postId || null, amount: Math.round(rub * 100) }
                });
                if (result.confirmationUrl) location.href = result.confirmationUrl;
            } catch (err) {
                status.textContent = err.message;
            }
        });
    }

    // --- Кабинет монетизации ---

    async function loadCampaigns() {
        try { state.campaigns = await api('/api/ads/mine'); }
        catch { state.campaigns = []; }
    }

    async function loadTips() {
        try { state.tips = await api('/api/tips/received'); }
        catch { state.tips = null; }
    }

    async function loadStats() {
        if (!state.user || !state.user.is_admin) { state.stats = null; return; }
        try { state.stats = await api('/api/owner/stats'); }
        catch { state.stats = null; }
    }

    function proSectionHtml() {
        const config = state.config;
        if (!config) return '';
        const pro = isProActive();
        return `
            <div class="card mon-card">
                <h3><i class="fas fa-crown"></i> Подписка Pro</h3>
                <p class="mon-muted">Отключает рекламу в ленте и в панели, добавляет
                    бейдж PRO и приоритет постов в ленте на 48 часов.</p>
                ${pro ? `
                    <div class="mon-status mon-status-active">
                        <i class="fas fa-check-circle"></i> Активна до ${esc(state.user.pro.until)} (UTC)
                    </div>` : `
                    <div class="mon-status">Сейчас подписки нет</div>`}
                <div class="mon-plans">
                    ${config.proPlans.map(plan => `
                        <button class="mon-plan" data-product="${plan.id}">
                            <span>${esc(plan.title)}</span>
                            <b>${fmt(plan.amount)}</b>
                        </button>
                    `).join('')}
                </div>
            </div>
        `;
    }

    function campaignFormHtml() {
        const config = state.config;
        if (!config) return '';
        return `
            <div class="card mon-card">
                <h3><i class="fas fa-bullhorn"></i> Рекламный кабинет</h3>
                <p class="mon-muted">Объявление показывается в ленте и в правой панели.
                    Оплата — за пакет показов, клики отслеживаются.</p>
                <input type="text" id="adTitle" maxlength="60" placeholder="Заголовок (до 60 символов)">
                <textarea id="adBody" maxlength="240" rows="2" placeholder="Текст объявления (до 240 символов)"></textarea>
                <input type="url" id="adLink" placeholder="Ссылка https://…">
                <input type="file" id="adImage" accept="image/*">
                <select id="adPackage">
                    ${config.adPackages.map(p => `<option value="${p.id}">${esc(p.title)} — ${fmt(p.amount)}</option>`).join('')}
                </select>
                <button class="btn-primary" id="adSubmit">Оплатить и запустить</button>
            </div>
        `;
    }

    function campaignsListHtml() {
        if (!state.campaigns.length) return '';
        return `
            <div class="card mon-card">
                <h3><i class="fas fa-chart-simple"></i> Мои кампании</h3>
                ${state.campaigns.map(ad => {
                    const left = Math.max(0, ad.impressions_budget - ad.impressions_served);
                    const progress = ad.impressions_budget
                        ? Math.min(100, Math.round((ad.impressions_served / ad.impressions_budget) * 100))
                        : 0;
                    return `
                        <div class="mon-campaign">
                            <div class="mon-campaign-head">
                                <b>${esc(ad.title)}</b>
                                <span class="mon-pill mon-pill-${ad.status}">${ad.status === 'active' ? 'активна' : 'на паузе'}</span>
                            </div>
                            <div class="mon-bar"><div style="width:${progress}%"></div></div>
                            <div class="mon-campaign-stats">
                                <span>${ad.impressions_served} / ${ad.impressions_budget} показов</span>
                                <span>клики: ${ad.clicks}</span>
                                <span>CTR: ${ad.ctr}%</span>
                                <span>осталось: ${left}</span>
                            </div>
                            <button class="mon-link-btn" data-toggle-ad="${ad.id}" data-status="${ad.status === 'active' ? 'paused' : 'active'}">
                                ${ad.status === 'active' ? 'Поставить на паузу' : 'Возобновить'}
                            </button>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    function tipsSectionHtml() {
        const tips = state.tips;
        if (!tips) return '';
        return `
            <div class="card mon-card">
                <h3><i class="fas fa-hand-holding-heart"></i> Донаты мне</h3>
                <p class="mon-muted">Получено за вычетом комиссии: <b>${fmt(tips.total)}</b>
                    (${tips.count} шт.). Выплаты проводятся вручную — сумма видна владельцу платформы.</p>
                ${tips.tips.length ? tips.tips.slice(0, 10).map(t => `
                    <div class="mon-tip-row">
                        <span>${esc(t.fullname)} <small>@${esc(t.username)}</small></span>
                        <b>+${fmt(t.net)}</b>
                    </div>
                `).join('') : '<p class="mon-muted">Пока донатов не было.</p>'}
            </div>
        `;
    }

    function ownerSectionHtml() {
        const stats = state.stats;
        if (!stats) return '';
        const r = stats.revenue;
        return `
            <div class="card mon-card mon-owner">
                <h3><i class="fas fa-sack-dollar"></i> Доходы платформы</h3>
                <p class="mon-muted">Видно только владельцу (${stats.mock
                    ? 'демо-платежи'
                    : 'реальные платежи'}). Данные на момент загрузки страницы.</p>
                <div class="mon-grid">
                    <div class="mon-kpi">
                        <span>Всего прошло платежей</span>
                        <b>${fmt(r.total)}</b>
                    </div>
                    <div class="mon-kpi">
                        <span>Подписки Pro</span>
                        <b>${fmt(r.pro)}</b>
                    </div>
                    <div class="mon-kpi">
                        <span>Реклама</span>
                        <b>${fmt(r.ads)}</b>
                    </div>
                    <div class="mon-kpi">
                        <span>Комиссия с донатов</span>
                        <b>${fmt(r.tipsFee)}</b>
                    </div>
                    <div class="mon-kpi">
                        <span>MRR по подпискам</span>
                        <b>${fmt(r.proMrr)}</b>
                    </div>
                    <div class="mon-kpi">
                        <span>К выплате авторам</span>
                        <b>${fmt(stats.payouts.owedToAuthors)}</b>
                    </div>
                </div>
                <div class="mon-campaign-stats mon-owner-activity">
                    <span>Pro: ${stats.users.pro} из ${stats.users.total} (${stats.users.conversion}%)</span>
                    <span>кампаний: ${stats.ads.campaigns}</span>
                    <span>показов: ${stats.ads.impressions}</span>
                    <span>кликов: ${stats.ads.clicks}</span>
                    <span>CTR: ${stats.ads.ctr}%</span>
                </div>
                ${stats.topAuthors.length ? `
                    <h4 class="mon-subtitle">Кому платить за донаты</h4>
                    ${stats.topAuthors.map(a => `
                        <div class="mon-tip-row">
                            <span>${esc(a.fullname)} <small>@${esc(a.username)}</small></span>
                            <b>${fmt(a.net)}</b>
                        </div>
                    `).join('')}` : ''}
                ${stats.recentPayments.length ? `
                    <h4 class="mon-subtitle">Последние платежи</h4>
                    <div class="mon-payments">
                        ${stats.recentPayments.map(p => `
                            <div class="mon-payment-row">
                                <span>#${p.id} · ${esc(p.username)}</span>
                                <span>${p.kind === 'pro' ? 'Pro' : p.kind === 'ads' ? 'реклама' : 'донат'}</span>
                                <span>${fmt(p.amount)}</span>
                                <span class="mon-pill mon-pill-${p.status}">${p.status}</span>
                            </div>
                        `).join('')}
                    </div>` : ''}
            </div>
        `;
    }

    function demoNoticeHtml() {
        if (!state.config || !state.config.mock) return '';
        return `
            <div class="card mon-demo-notice">
                <b><i class="fas fa-flask"></i> Демо-режим платежей.</b>
                Реальные деньги не списываются: оплата эмулируется на тестовой странице.
                Чтобы принимать настоящие платежи, задайте PAYMENTS_PROVIDER=yookassa и ключи
                ЮKassa — инструкция в <code>MONETIZATION.md</code>.
            </div>
        `;
    }

    async function renderMoney() {
        const host = document.getElementById('moneyContent');
        if (!host) return;
        if (!state.user) await loadUser();
        if (!state.user) return;
        await Promise.all([loadCampaigns(), loadTips(), loadStats()]);

        host.innerHTML = [
            demoNoticeHtml(),
            proSectionHtml(),
            campaignFormHtml(),
            campaignsListHtml(),
            tipsSectionHtml(),
            ownerSectionHtml()
        ].join('');

        // --- обработчики ---
        host.querySelectorAll('.mon-plan').forEach(btn => {
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                try {
                    const result = await api('/api/billing/checkout/pro', {
                        method: 'POST',
                        body: { product: btn.dataset.product }
                    });
                    if (result.confirmationUrl) location.href = result.confirmationUrl;
                } catch (err) {
                    toast(err.message, 'error');
                    btn.disabled = false;
                }
            });
        });

        const submit = host.querySelector('#adSubmit');
        if (submit) {
            submit.addEventListener('click', async () => {
                const title = host.querySelector('#adTitle').value.trim();
                const body = host.querySelector('#adBody').value.trim();
                const link = host.querySelector('#adLink').value.trim();
                const packageId = host.querySelector('#adPackage').value;
                let image = null;
                const fileInput = host.querySelector('#adImage');
                if (fileInput.files.length) {
                    try { image = await shrinkImage(fileInput.files[0]); }
                    catch (err) { toast(err.message, 'error'); return; }
                }
                if (!title || !body) { toast('Заполните заголовок и текст', 'error'); return; }
                submit.disabled = true;
                try {
                    const result = await api('/api/ads/campaigns', {
                        method: 'POST',
                        body: { title, body, link, image, packageId }
                    });
                    if (result.confirmationUrl) location.href = result.confirmationUrl;
                } catch (err) {
                    toast(err.message, 'error');
                    submit.disabled = false;
                }
            });
        }

        host.querySelectorAll('[data-toggle-ad]').forEach(btn => {
            btn.addEventListener('click', async () => {
                try {
                    await api(`/api/ads/campaigns/${btn.dataset.toggleAd}/status`, {
                        method: 'POST',
                        body: { status: btn.dataset.status }
                    });
                    await renderMoney();
                } catch (err) { toast(err.message, 'error'); }
            });
        });
    }

    // Уменьшаем картинку объявления в браузере, чтобы не гнать на сервер
    // несколько мегабайт base64.
    function shrinkImage(file) {
        return new Promise((resolve, reject) => {
            if (!file.type.startsWith('image/')) {
                reject(new Error('Нужен файл изображения'));
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                const img = new Image();
                img.onload = () => {
                    const maxW = 600;
                    const scale = Math.min(1, maxW / img.width);
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.round(img.width * scale);
                    canvas.height = Math.round(img.height * scale);
                    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL('image/jpeg', 0.8));
                };
                img.onerror = () => reject(new Error('Не удалось прочитать изображение'));
                img.src = reader.result;
            };
            reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
            reader.readAsDataURL(file);
        });
    }

    async function load() {
        if (!state.user) await loadUser();
        if (!state.config) {
            try { state.config = await api('/api/billing/config'); } catch { /* ignore */ }
        }
        await renderMoney();
    }

    // Публичный интерфейс для app.js
    window.KablanMoney = {
        init: async function () {
            try { state.config = await api('/api/billing/config'); } catch { /* ignore */ }
            await loadUser();
            updateProBadge();
            loadSidebarAd();
            handleReturnFromPayment();
        },
        load,
        renderMoney,
        insertFeedAd,
        loadSidebarAd,
        openTipModal,
        toast,
        refreshAccount
    };
})();
