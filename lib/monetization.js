// ============================================================================
//  Монетизация: Pro-подписка, рекламные кампании, донаты авторам и отчёт
//  владельца платформы.
//
//  Все суммы — в копейках.
// ============================================================================

const { safe, splitFee } = require('./db-utils');

const AD_LIMITS = {
    titleMax: 60,
    bodyMax: 240,
    linkMax: 500,
    imageMaxBytes: 300 * 1024, // режем картинку объявления, чтобы не раздувать БД
    frequencyMinutes: 60,      // одно и то же объявление не чаще раза в час на слот
    slots: ['feed', 'sidebar'] // лента и правая панель считаются как разные места
};

function isHttpUrl(value) {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

function createMonetization({ app, db, dbq, billing, isAdmin }) {
    const { TIPS } = billing;

    // --- Pro-статус ---
    app.get('/api/pro/status', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const row = await dbq.get(
            `SELECT pro_until, (pro_until > datetime('now')) AS is_pro FROM users WHERE id = ?`,
            [req.session.userId]
        );
        res.json({
            active: !!(row && row.is_pro),
            until: row?.pro_until || null,
            plan: billing.PRO_PLANS.pro_month
        });
    }));

    // --- Реклама: выдача ---
    // Pro-подписчики рекламу не видят — это и есть главная ценность подписки.
    app.get('/api/ads/serve', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });

        const me = await dbq.get(
            `SELECT id, (pro_until > datetime('now')) AS is_pro FROM users WHERE id = ?`,
            [req.session.userId]
        );
        if (!me) return res.status(401).json({ error: 'Unauthorized' });
        if (me.is_pro) return res.json({ ad: null, reason: 'pro' });

        // Место показа: лента или правая панель. Частотное ограничение
        // считается отдельно для каждого места.
        const slot = AD_LIMITS.slots.includes(req.query.slot) ? req.query.slot : 'feed';
        const freq = `-${AD_LIMITS.frequencyMinutes} minutes`;
        // Берём активное объявление с остатком бюджета, которое этот
        // пользователь не видел в этом месте последний час.
        // Сначала — самые «недокрученные».
        const ad = await dbq.get(
            `SELECT * FROM ads
             WHERE status = 'active'
               AND impressions_served < impressions_budget
               AND (ends_at IS NULL OR ends_at > datetime('now'))
               AND owner_id != ?
               AND id NOT IN (
                   SELECT ad_id FROM ad_events
                   WHERE user_id = ? AND slot = ? AND kind = 'impression'
                     AND created_at > datetime('now', ?)
               )
             ORDER BY (impressions_served * 1.0 / MAX(impressions_budget, 1)) ASC, RANDOM()
             LIMIT 1`,
            [me.id, me.id, slot, freq]
        );
        if (!ad) return res.json({ ad: null, reason: 'no_campaigns' });

        await dbq.run('UPDATE ads SET impressions_served = impressions_served + 1 WHERE id = ?', [ad.id]);
        await dbq.run(
            `INSERT INTO ad_events (ad_id, user_id, kind, slot) VALUES (?, ?, 'impression', ?)`,
            [ad.id, me.id, slot]
        );
        // Раз в ~50 показов подчищаем старые события, чтобы таблица не росла вечно.
        if (Math.random() < 0.02) {
            await dbq.run(`DELETE FROM ad_events WHERE created_at < datetime('now', '-7 days')`);
        }

        res.json({
            slot,
            ad: {
                id: ad.id,
                title: ad.title,
                body: ad.body,
                image: ad.image,
                link: ad.link
            }
        });
    }));

    // Клик по объявлению. Переход считаем на сервере, а не в браузере.
    app.post('/api/ads/:id/click', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const ad = await dbq.get('SELECT id, link, status FROM ads WHERE id = ?', [req.params.id]);
        if (!ad || ad.status !== 'active') return res.status(404).json({ error: 'Объявление не найдено' });
        await dbq.run('UPDATE ads SET clicks = clicks + 1 WHERE id = ?', [ad.id]);
        await dbq.run(
            `INSERT INTO ad_events (ad_id, user_id, kind, slot) VALUES (?, ?, 'click', ?)`,
            [ad.id, req.session.userId,
             AD_LIMITS.slots.includes(req.body?.slot) ? req.body.slot : 'feed']
        );
        res.json({ ok: true, link: isHttpUrl(ad.link) ? ad.link : null });
    }));

    // --- Реклама: кампании ---
    app.get('/api/ads/mine', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const ads = await dbq.all(
            `SELECT id, title, body, image, link, status, impressions_budget,
                    impressions_served, clicks, created_at, ends_at
             FROM ads WHERE owner_id = ? ORDER BY created_at DESC`,
            [req.session.userId]
        );
        res.json(ads.map(a => ({
            ...a,
            ctr: a.impressions_served > 0
                ? Number(((a.clicks / a.impressions_served) * 100).toFixed(2))
                : 0
        })));
    }));

    // Запуск кампании: сначала оплата пакета показов, кампания создаётся
    // только после успешного платежа (см. billing.fulfill).
    app.post('/api/ads/campaigns', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const { title, body, link, image, packageId } = req.body || {};
        const pack = billing.AD_PACKAGES[packageId];
        if (!pack) return res.status(400).json({ error: 'Выберите рекламный пакет' });
        if (!title || !title.trim()) return res.status(400).json({ error: 'Нужен заголовок' });
        if (!body || !body.trim()) return res.status(400).json({ error: 'Нужен текст объявления' });
        if (title.length > AD_LIMITS.titleMax) return res.status(400).json({ error: `Заголовок до ${AD_LIMITS.titleMax} символов` });
        if (body.length > AD_LIMITS.bodyMax) return res.status(400).json({ error: `Текст до ${AD_LIMITS.bodyMax} символов` });
        if (link && !isHttpUrl(link)) return res.status(400).json({ error: 'Ссылка должна начинаться с http:// или https://' });
        if (image && String(image).length > AD_LIMITS.imageMaxBytes) {
            return res.status(400).json({ error: 'Картинка слишком большая (максимум ~200 КБ)' });
        }

        const result = await billing.startPayment({
            userId: req.session.userId,
            kind: 'ads',
            amount: pack.amount,
            description: `Реклама «${title.trim().slice(0, 40)}» · ${pack.title}`,
            meta: {
                packageId: pack.id,
                title: title.trim(),
                body: body.trim(),
                link: link ? link.trim() : null,
                image: image || null
            }
        });
        res.json(result);
    }));

    app.post('/api/ads/campaigns/:id/status', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const ad = await dbq.get('SELECT * FROM ads WHERE id = ?', [req.params.id]);
        if (!ad) return res.status(404).json({ error: 'Кампания не найдена' });
        if (ad.owner_id !== req.session.userId && !(await isAdmin(req))) {
            return res.status(403).json({ error: 'Нет доступа' });
        }
        const status = req.body.status;
        if (!['active', 'paused'].includes(status)) {
            return res.status(400).json({ error: 'Можно только включить или поставить на паузу' });
        }
        await dbq.run('UPDATE ads SET status = ? WHERE id = ?', [status, ad.id]);
        res.json({ status });
    }));

    // --- Донаты авторам ---
    app.post('/api/tips', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const toUserId = Number(req.body.to_user_id);
        const amount = Math.round(Number(req.body.amount));
        const postId = req.body.post_id ? Number(req.body.post_id) : null;

        if (!Number.isFinite(toUserId) || toUserId <= 0) return res.status(400).json({ error: 'Неверный получатель' });
        if (toUserId === req.session.userId) return res.status(400).json({ error: 'Себе донатить нельзя' });
        if (!Number.isFinite(amount) || amount < TIPS.min) {
            return res.status(400).json({ error: `Минимальная сумма — ${TIPS.min / 100} ₽` });
        }
        if (amount > TIPS.max) return res.status(400).json({ error: `Максимальная сумма — ${TIPS.max / 100} ₽` });

        const recipient = await dbq.get('SELECT id, fullname FROM users WHERE id = ?', [toUserId]);
        if (!recipient) return res.status(404).json({ error: 'Получатель не найден' });

        const { fee, net } = splitFee(amount, TIPS.feePercent);
        const result = await billing.startPayment({
            userId: req.session.userId,
            kind: 'tip',
            amount,
            description: `Донат для ${recipient.fullname}`.slice(0, 128),
            meta: { toUserId, postId, fee, net }
        });
        res.json({ ...result, fee, net });
    }));

    app.get('/api/tips/received', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const tips = await dbq.all(
            `SELECT t.id, t.amount, t.fee, t.net, t.created_at,
                    u.fullname, u.username
             FROM tips t JOIN users u ON t.from_user_id = u.id
             WHERE t.to_user_id = ? AND t.status = 'succeeded'
             ORDER BY t.created_at DESC LIMIT 50`,
            [req.session.userId]
        );
        const total = tips.reduce((sum, t) => sum + t.net, 0);
        res.json({ total, count: tips.length, tips });
    }));

    // --- Отчёт владельца платформы ---
    app.get('/api/owner/stats', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        if (!(await isAdmin(req))) return res.status(403).json({ error: 'Только для владельца платформы' });

        const byKind = await dbq.all(
            `SELECT kind, SUM(amount) AS amount, COUNT(*) AS count
             FROM payments WHERE status = 'succeeded' GROUP BY kind`
        );
        const revenue = { pro: 0, ads: 0, tip: 0, tipFee: 0, total: 0 };
        for (const row of byKind) {
            revenue[row.kind] = row.amount;
            revenue.total += row.amount;
        }

        const users = await dbq.get('SELECT COUNT(*) AS total FROM users');
        const proUsers = await dbq.get(
            `SELECT COUNT(*) AS total FROM users WHERE pro_until > datetime('now')`
        );
        const tips = await dbq.get(
            `SELECT COALESCE(SUM(amount), 0) AS gross, COALESCE(SUM(fee), 0) AS fee,
                    COALESCE(SUM(net), 0) AS owed FROM tips WHERE status = 'succeeded'`
        );
        const ads = await dbq.get(
            `SELECT COUNT(*) AS total,
                    COALESCE(SUM(impressions_served), 0) AS impressions,
                    COALESCE(SUM(clicks), 0) AS clicks
             FROM ads`
        );
        const recent = await dbq.all(
            `SELECT p.id, p.kind, p.amount, p.status, p.created_at, p.paid_at,
                    u.username
             FROM payments p JOIN users u ON p.user_id = u.id
             ORDER BY p.id DESC LIMIT 10`
        );
        const authors = await dbq.all(
            `SELECT u.id, u.username, u.fullname,
                    SUM(t.net) AS net, COUNT(t.id) AS count
             FROM tips t JOIN users u ON t.to_user_id = u.id
             WHERE t.status = 'succeeded'
             GROUP BY u.id ORDER BY net DESC LIMIT 20`
        );

        const monthlyPro = billing.PRO_PLANS.pro_month.amount;
        res.json({
            revenue: {
                ...revenue,
                tipNet: tips.owed,
                tipsFee: tips.fee,
                // «MRR»: сколько платформе принесут текущие Pro-подписчики
                // за месяц, если продлятся по месячному тарифу.
                proMrr: proUsers.total * monthlyPro
            },
            users: {
                total: users.total,
                pro: proUsers.total,
                conversion: users.total ? Number(((proUsers.total / users.total) * 100).toFixed(1)) : 0
            },
            ads: {
                campaigns: ads.total,
                impressions: ads.impressions,
                clicks: ads.clicks,
                ctr: ads.impressions ? Number(((ads.clicks / ads.impressions) * 100).toFixed(2)) : 0
            },
            tips: { gross: tips.gross, fee: tips.fee, owed: tips.owed },
            recentPayments: recent,
            topAuthors: authors,
            payouts: { owedToAuthors: tips.owed, feePercent: TIPS.feePercent },
            mock: billing.isMock
        });
    }));

    return {};
}

module.exports = { createMonetization, AD_LIMITS };
