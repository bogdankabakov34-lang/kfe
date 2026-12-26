// ============================================================================
//  Платежи и тарифы.
//  Провайдер выбирается переменной окружения PAYMENTS_PROVIDER:
//    - "mock"     (по умолчанию) — деньги НЕ списываются, оплата имитируется.
//                   Нужен для разработки и демонстрации.
//    - "yookassa" — реальные платежи через ЮKassa (нужны YOOKASSA_SHOP_ID и
//                   YOOKASSA_SECRET_KEY, а также ИП/ООО или самозанятость).
//  Один и тот же код работает с обоими, поэтому переключение = смена .env.
// ============================================================================

const crypto = require('crypto');
const { splitFee } = require('./db-utils');
const { notify } = require('./social');

// --- Тарифы. Суммы хранятся в копейках (целые числа), чтобы не ловить копеечные
// --- расхождения на округлении float.
const PRO_PLANS = {
    pro_month: { id: 'pro_month', title: 'Pro на месяц', amount: 29900, days: 30 },
    pro_year: { id: 'pro_year', title: 'Pro на год', amount: 299000, days: 365 }
};

const AD_PACKAGES = {
    ads_start: { id: 'ads_start', title: 'Старт · 2 000 показов', amount: 49000, impressions: 2000 },
    ads_standard: { id: 'ads_standard', title: 'Стандарт · 5 000 показов', amount: 99000, impressions: 5000 },
    ads_max: { id: 'ads_max', title: 'Максимум · 12 000 показов', amount: 199000, impressions: 12000 }
};

const TIPS = { min: 5000, max: 100000, feePercent: 10 };

// --- Провайдеры -------------------------------------------------------------

const mockProvider = {
    id: 'mock',
    async createPayment({ payment, returnUrl }) {
        // Никаких сетевых вызовов: отправляем пользователя на тестовую страницу.
        return {
            providerPaymentId: 'mock_' + crypto.randomUUID(),
            confirmationUrl: `/mock-pay.html?payment=${payment.id}`
        };
    },
    async getPayment() {
        return { status: 'succeeded', paid: true };
    }
};

// ЮKassa: https://yookassa.ru/developers/api
const yookassaProvider = {
    id: 'yookassa',
    shopId: process.env.YOOKASSA_SHOP_ID,
    secretKey: process.env.YOOKASSA_SECRET_KEY,
    apiBase: 'https://api.yookassa.ru/v3',

    async request(pathname, method, body, idempotenceKey) {
        const auth = Buffer.from(`${this.shopId}:${this.secretKey}`).toString('base64');
        const res = await fetch(this.apiBase + pathname, {
            method,
            headers: {
                'Authorization': `Basic ${auth}`,
                'Content-Type': 'application/json',
                ...(idempotenceKey ? { 'Idempotence-Key': idempotenceKey } : {})
            },
            body: body ? JSON.stringify(body) : undefined
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const detail = data?.description || data?.type || `HTTP ${res.status}`;
            throw new Error(`ЮKassa: ${detail}`);
        }
        return data;
    },

    async createPayment({ payment, returnUrl, idempotenceKey }) {
        const data = await this.request('/payments', 'POST', {
            amount: { value: (payment.amount / 100).toFixed(2), currency: 'RUB' },
            capture: true,
            description: (payment.description || 'Оплата в KABLAN').slice(0, 128),
            confirmation: { type: 'redirect', return_url: returnUrl },
            metadata: { payment_id: String(payment.id), user_id: String(payment.user_id) }
        }, idempotenceKey);
        return {
            providerPaymentId: data.id,
            confirmationUrl: data.confirmation?.confirmation_url
        };
    },

    async getPayment(providerPaymentId) {
        return this.request(`/payments/${providerPaymentId}`, 'GET');
    }
};

function selectProvider() {
    const mode = (process.env.PAYMENTS_PROVIDER || 'mock').toLowerCase();
    if (mode === 'yookassa') {
        if (yookassaProvider.shopId && yookassaProvider.secretKey) return yookassaProvider;
        console.warn('[billing] PAYMENTS_PROVIDER=yookassa, но ключи не заданы — включён тестовый режим');
    }
    return mockProvider;
}

// --- Модуль -----------------------------------------------------------------

function createBilling({ app, db, dbq, safe, isAdmin }) {
    const provider = selectProvider();
    const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');

    // Тестовый режим: деньги не двигаются. Явно сообщаем об этом в интерфейсе.
    const isMock = provider.id === 'mock';

    console.log(`[billing] провайдер платежей: ${provider.id}${isMock ? ' (демо, реальных списаний нет)' : ''}`);

    // --- Внутренние функции ---

    // Продлеваем Pro: если подписка ещё активна — добавляем дни к её концу,
    // иначе считаем от текущего момента. Всё в UTC-времени SQLite.
    async function grantPro(userId, days) {
        await dbq.run(
            `UPDATE users SET pro_until = datetime(
                CASE WHEN pro_until IS NOT NULL AND pro_until > datetime('now')
                     THEN pro_until ELSE datetime('now') END,
                ?)
             WHERE id = ?`,
            [`+${Number(days)} days`, userId]
        );
    }

    function parseMeta(raw) {
        try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
    }

    // Начисление после успешной оплаты. Вызывается и из webhook, и из mock-confirm,
    // поэтому обязано быть идемпотентным.
    async function fulfill(payment) {
        // Атомарно «забираем» платёж в обработку: если его уже обработали — выходим.
        const claim = await dbq.run(
            `UPDATE payments SET status = 'processing' WHERE id = ? AND status = 'pending'`,
            [payment.id]
        );
        if (claim.changes === 0) return { alreadyPaid: true };

        const meta = parseMeta(payment.meta);
        try {
            if (payment.kind === 'pro') {
                await grantPro(payment.user_id, meta.days || PRO_PLANS.pro_month.days);
            } else if (payment.kind === 'ads') {
                const pack = AD_PACKAGES[meta.packageId];
                if (!pack) throw new Error('Неизвестный рекламный пакет');
                await dbq.run(
                    `INSERT INTO ads (owner_id, title, body, image, link, status,
                                      impressions_budget, payment_id, ends_at)
                     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, datetime('now', '+90 days'))`,
                    [payment.user_id, meta.title, meta.body, meta.image || null,
                     meta.link || null, pack.impressions, payment.id]
                );
            } else if (payment.kind === 'tip') {
                const { fee, net } = splitFee(payment.amount, TIPS.feePercent);
                await dbq.run(
                    `INSERT INTO tips (from_user_id, to_user_id, post_id, amount, fee, net,
                                       payment_id, status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'succeeded')`,
                    [payment.user_id, meta.toUserId, meta.postId || null,
                     payment.amount, fee, net, payment.id]
                );
                // Автору приходит уведомление о донате.
                notify(db, {
                    userId: meta.toUserId,
                    actorId: payment.user_id,
                    kind: 'tip',
                    postId: meta.postId || null
                });
            } else {
                throw new Error(`Неизвестный тип платежа: ${payment.kind}`);
            }

            await dbq.run(
                `UPDATE payments SET status = 'succeeded', paid_at = datetime('now') WHERE id = ?`,
                [payment.id]
            );
            return { ok: true, kind: payment.kind };
        } catch (err) {
            // Не смогли выполнить обязательства — возвращаем платёж в очередь,
            // а не теряем его.
            await dbq.run(`UPDATE payments SET status = 'pending' WHERE id = ?`, [payment.id]);
            throw err;
        }
    }

    // Создаёт запись платежа и платёж у провайдера. Возвращает ссылку на оплату.
    async function startPayment({ userId, kind, amount, description, meta }) {
        const idempotenceKey = crypto.randomUUID();
        const { lastID } = await dbq.run(
            `INSERT INTO payments (user_id, kind, amount, description, meta,
                                   provider, idempotence_key, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [userId, kind, amount, description || '', JSON.stringify(meta || {}),
             provider.id, idempotenceKey]
        );

        const payment = { id: lastID, user_id: userId, amount, description };
        try {
            const created = await provider.createPayment({
                payment,
                returnUrl: `${appUrl}/?paid=${lastID}`,
                idempotenceKey
            });
            await dbq.run(
                `UPDATE payments SET provider_payment_id = ?, confirmation_url = ? WHERE id = ?`,
                [created.providerPaymentId, created.confirmationUrl || null, lastID]
            );
            return {
                paymentId: lastID,
                confirmationUrl: created.confirmationUrl,
                amount
            };
        } catch (err) {
            await dbq.run(
                `UPDATE payments SET status = 'canceled', description = ? WHERE id = ?`,
                [`Ошибка провайдера: ${err.message}`.slice(0, 250), lastID]
            );
            throw err;
        }
    }

    // --- API ---

    // Тарифы и режим работы платежей (нужно фронтенду для честных подписей).
    app.get('/api/billing/config', (req, res) => {
        res.json({
            provider: provider.id,
            mock: isMock,
            currency: 'RUB',
            proPlans: Object.values(PRO_PLANS),
            adPackages: Object.values(AD_PACKAGES),
            tips: TIPS
        });
    });

    // Оформить Pro.
    app.post('/api/billing/checkout/pro', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const plan = PRO_PLANS[req.body.product] || PRO_PLANS.pro_month;
        const result = await startPayment({
            userId: req.session.userId,
            kind: 'pro',
            amount: plan.amount,
            description: `${plan.title} в KABLAN`,
            meta: { planId: plan.id, days: plan.days }
        });
        res.json(result);
    }));

    // Статус конкретного платежа (опрашивается фронтендом после возврата с оплаты).
    app.get('/api/billing/payments/:id', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const payment = await dbq.get('SELECT * FROM payments WHERE id = ?', [req.params.id]);
        if (!payment) return res.status(404).json({ error: 'Платёж не найден' });
        if (payment.user_id !== req.session.userId && !(await isAdmin(req))) {
            return res.status(403).json({ error: 'Нет доступа' });
        }
        res.json({
            id: payment.id,
            kind: payment.kind,
            amount: payment.amount,
            status: payment.status,
            confirmationUrl: payment.confirmation_url,
            createdAt: payment.created_at,
            paidAt: payment.paid_at
        });
    }));

    // Подтверждение оплаты в тестовом режиме (эмуляция успешного платежа).
    app.post('/api/billing/mock/confirm/:id', safe(async (req, res) => {
        if (!isMock) return res.status(403).json({ error: 'Тестовый режим выключен' });
        const payment = await dbq.get('SELECT * FROM payments WHERE id = ?', [req.params.id]);
        if (!payment) return res.status(404).json({ error: 'Платёж не найден' });
        if (payment.user_id !== req.session.userId && !(await isAdmin(req))) {
            return res.status(403).json({ error: 'Нет доступа' });
        }
        const result = await fulfill(payment);
        res.json({ ...result, status: 'succeeded' });
    }));

    // Отмена в тестовом режиме — чтобы можно было проверить и неудачный сценарий.
    app.post('/api/billing/mock/cancel/:id', safe(async (req, res) => {
        if (!isMock) return res.status(403).json({ error: 'Тестовый режим выключен' });
        const payment = await dbq.get('SELECT * FROM payments WHERE id = ?', [req.params.id]);
        if (!payment) return res.status(404).json({ error: 'Платёж не найден' });
        if (payment.user_id !== req.session.userId && !(await isAdmin(req))) {
            return res.status(403).json({ error: 'Нет доступа' });
        }
        await dbq.run(
            `UPDATE payments SET status = 'canceled' WHERE id = ? AND status = 'pending'`,
            [payment.id]
        );
        res.json({ status: 'canceled' });
    }));

    // Webhook ЮKassa. Телу запроса не доверяем: статус перепроверяем в API.
    app.post('/api/billing/webhook/yookassa', safe(async (req, res) => {
        if (provider.id !== 'yookassa') return res.status(404).json({ error: 'Не включено' });
        const providerPaymentId = req.body?.object?.id;
        if (!providerPaymentId) return res.json({ ok: true });

        const payment = await dbq.get(
            'SELECT * FROM payments WHERE provider_payment_id = ?',
            [providerPaymentId]
        );
        if (!payment) return res.json({ ok: true });

        const remote = await provider.getPayment(providerPaymentId);
        if (remote.status === 'succeeded' && remote.paid) {
            await fulfill(payment);
        } else if (remote.status === 'canceled') {
            await dbq.run(
                `UPDATE payments SET status = 'canceled' WHERE id = ? AND status = 'pending'`,
                [payment.id]
            );
        }
        res.json({ ok: true });
    }));

    return { provider, isMock, PRO_PLANS, AD_PACKAGES, TIPS, startPayment, fulfill, grantPro };
}

module.exports = { createBilling, PRO_PLANS, AD_PACKAGES, TIPS };
