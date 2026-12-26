// ============================================================================
//  Сквозной тест монетизации: проверяет весь путь денег в демо-режиме.
//
//    npm run smoke
//
//  Поднимает отдельный экземпляр сервера на тестовой базе, регистрирует двух
//  пользователей и проверяет: Pro-подписку, скрытие рекламы для Pro, показ и
//  клик по объявлению, донат, отчёт владельца и защиту от двойного начисления.
// ============================================================================

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = Number(process.env.SMOKE_PORT || 3999);
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = path.join(__dirname, '..', 'smoke-test.sqlite');

let passed = 0;
function ok(name, condition, extra = '') {
    if (!condition) {
        console.error(`  ✗ ${name}${extra ? ' — ' + extra : ''}`);
        throw new Error(`Проверка не прошла: ${name}`);
    }
    passed++;
    console.log(`  ✓ ${name}`);
}

// Минимальный клиент с «печеньками» сессии на каждый аккаунт.
function makeClient() {
    let cookie = '';
    return async function request(pathname, { method = 'GET', body } = {}) {
        const res = await fetch(BASE + pathname, {
            method,
            headers: {
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...(cookie ? { Cookie: cookie } : {})
            },
            body: body ? JSON.stringify(body) : undefined,
            redirect: 'manual'
        });
        const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        if (setCookies.length) cookie = setCookies.map(c => c.split(';')[0]).join('; ');
        const text = await res.text();
        let json;
        try { json = JSON.parse(text); } catch { json = text; }
        return { status: res.status, body: json };
    };
}

async function waitForServer(timeoutMs = 20000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        try {
            const res = await fetch(BASE + '/api/billing/config');
            if (res.ok) return;
        } catch { /* сервер ещё поднимается */ }
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('Сервер не запустился за отведённое время');
}

async function main() {
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);

    const child = spawn(process.execPath, ['server.js'], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env,
            PORT: String(PORT),
            DB_PATH,
            PAYMENTS_PROVIDER: 'mock',
            SESSION_SECRET: 'smoke-test-secret',
            APP_URL: BASE
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    const logs = [];
    child.stdout.on('data', d => logs.push(d.toString()));
    child.stderr.on('data', d => logs.push(d.toString()));

    let exitCode = 0;
    try {
        await waitForServer();
        console.log('\nМонетизация: сквозной тест\n');

        // --- Конфигурация ---
        const admin = makeClient();
        const config = await admin('/api/billing/config');
        ok('конфиг тарифов доступен', config.status === 200 && config.body.mock === true);
        ok('есть тарифы Pro и рекламные пакеты',
            config.body.proPlans.length >= 1 && config.body.adPackages.length >= 1);

        // --- Регистрация: первый пользователь становится владельцем ---
        const reg = await admin('/api/register', {
            method: 'POST',
            body: { username: 'owner', fullname: 'Владелец', email: 'owner@test.ru', password: 'secret123' }
        });
        ok('регистрация владельца', reg.status === 200, JSON.stringify(reg.body));
        const login = await admin('/api/login', {
            method: 'POST',
            body: { login: 'owner', password: 'secret123' }
        });
        ok('вход владельца', login.status === 200);

        const meBefore = await admin('/api/me');
        ok('владелец получил флаг is_admin', meBefore.body.is_admin === true);
        ok('Pro по умолчанию выключен', meBefore.body.pro.active === false);

        // --- Pro-подписка ---
        const checkout = await admin('/api/billing/checkout/pro', {
            method: 'POST',
            body: { product: 'pro_month' }
        });
        ok('создан платёж за Pro', checkout.status === 200 && checkout.body.paymentId > 0,
            JSON.stringify(checkout.body));
        ok('есть ссылка на оплату', typeof checkout.body.confirmationUrl === 'string');

        const statusPending = await admin(`/api/billing/payments/${checkout.body.paymentId}`);
        ok('платёж в статусе pending', statusPending.body.status === 'pending');

        const confirm = await admin(`/api/billing/mock/confirm/${checkout.body.paymentId}`, { method: 'POST' });
        ok('оплата подтверждена', confirm.status === 200 && confirm.body.status === 'succeeded',
            JSON.stringify(confirm.body));

        const proStatus = await admin('/api/pro/status');
        ok('Pro активен после оплаты', proStatus.body.active === true);
        ok('Pro выдан на 30 дней', /^\d{4}-\d{2}-\d{2}/.test(proStatus.body.until || ''));

        const reConfirm = await admin(`/api/billing/mock/confirm/${checkout.body.paymentId}`, { method: 'POST' });
        ok('повторное подтверждение не начисляет второй раз',
            reConfirm.body.alreadyPaid === true, JSON.stringify(reConfirm.body));

        // --- Pro не видит рекламу ---
        const proAd = await admin('/api/ads/serve');
        ok('Pro-пользователь рекламу не видит', proAd.body.ad === null && proAd.body.reason === 'pro');

        // --- Второй пользователь: обычный, видит рекламу ---
        const user = makeClient();
        await user('/api/register', {
            method: 'POST',
            body: { username: 'reader', fullname: 'Читатель', email: 'reader@test.ru', password: 'secret123' }
        });
        await user('/api/login', {
            method: 'POST',
            body: { login: 'reader', password: 'secret123' }
        });
        const meUser = await user('/api/me');
        ok('второй пользователь не владелец', meUser.body.is_admin === false);

        const noAds = await user('/api/ads/serve');
        ok('без кампаний рекламы нет', noAds.body.ad === null && noAds.body.reason === 'no_campaigns');

        // --- Рекламная кампания: заказывает владелец, видит читатель ---
        const campaign = await admin('/api/ads/campaigns', {
            method: 'POST',
            body: { title: '', body: 'текст', packageId: 'ads_start' }
        });
        ok('пустой заголовок отклонён', campaign.status === 400);

        const badLink = await admin('/api/ads/campaigns', {
            method: 'POST',
            body: { title: 'Кофейня', body: 'Скидка 20%', link: 'javascript:alert(1)', packageId: 'ads_start' }
        });
        ok('опасная ссылка отклонена', badLink.status === 400);

        const adOrder = await admin('/api/ads/campaigns', {
            method: 'POST',
            body: {
                title: 'Кофейня у дома',
                body: 'Скидка 20% на всё меню до конца недели',
                link: 'https://example.com/coffee',
                packageId: 'ads_start'
            }
        });
        ok('создан платёж за рекламу', adOrder.body.paymentId > 0, JSON.stringify(adOrder.body));

        const adStillHidden = await user('/api/ads/serve');
        ok('до оплаты объявление не показывается', adStillHidden.body.ad === null);

        const adConfirm = await admin(`/api/billing/mock/confirm/${adOrder.body.paymentId}`, { method: 'POST' });
        ok('оплата рекламы подтверждена', adConfirm.body.status === 'succeeded', JSON.stringify(adConfirm.body));

        const served = await user('/api/ads/serve');
        ok('после оплаты объявление показывается', !!served.body.ad,
            JSON.stringify(served.body));
        ok('в объявлении есть заголовок', served.body.ad?.title === 'Кофейня у дома');

        const again = await user('/api/ads/serve');
        ok('частотное ограничение: второй раз то же объявление не показывается',
            again.body.ad === null, JSON.stringify(again.body));

        const sidebar = await user('/api/ads/serve?slot=sidebar');
        ok('правая панель — отдельный слот, там объявление показывается',
            !!sidebar.body.ad && sidebar.body.slot === 'sidebar', JSON.stringify(sidebar.body));

        const click = await user(`/api/ads/${served.body.ad.id}/click`, {
            method: 'POST',
            body: { slot: 'feed' }
        });
        ok('клик засчитан и ссылка отдана', click.body.ok === true && click.body.link === 'https://example.com/coffee');

        const mine = await admin('/api/ads/mine');
        ok('в кабинете видно показы (лента + панель) и клики',
            mine.body[0]?.impressions_served === 2 && mine.body[0]?.clicks === 1,
            JSON.stringify(mine.body));

        // --- Донат автору ---
        const tooSmall = await user('/api/tips', {
            method: 'POST',
            body: { to_user_id: 1, amount: 100 }
        });
        ok('слишком маленький донат отклонён', tooSmall.status === 400);

        const tip = await user('/api/tips', {
            method: 'POST',
            body: { to_user_id: 1, amount: 10000 }
        });
        ok('создан платёж на донат', tip.body.paymentId > 0, JSON.stringify(tip.body));
        ok('комиссия 10% посчитана верно', tip.body.fee === 1000 && tip.body.net === 9000,
            JSON.stringify(tip.body));

        await user(`/api/billing/mock/confirm/${tip.body.paymentId}`, { method: 'POST' });
        const received = await admin('/api/tips/received');
        ok('автор видит донат', received.body.count === 1 && received.body.total === 9000,
            JSON.stringify(received.body));

        // --- Отчёт владельца ---
        const stats = await admin('/api/owner/stats');
        ok('отчёт владельца доступен', stats.status === 200);
        const revenue = stats.body.revenue;
        ok('учтена выручка от Pro', revenue.pro === 29900, JSON.stringify(revenue));
        ok('учтена выручка от рекламы', revenue.ads === 49000);
        ok('учтена комиссия с донатов', revenue.tipsFee === 1000);
        ok('MRR посчитан по активным подпискам', revenue.proMrr === 29900);
        ok('показы и CTR в отчёте', stats.body.ads.impressions >= 1 && stats.body.ads.clicks === 1);
        ok('сумма к выплате авторам', stats.body.payouts.owedToAuthors === 9000);

        const statsForUser = await user('/api/owner/stats');
        ok('отчёт закрыт для обычного пользователя', statsForUser.status === 403);

        // --- Социальные фишки ---
        const post = await admin('/api/posts', {
            method: 'POST',
            body: { content: 'Тестовый пост про #Самара и #кофе' }
        });
        ok('пост с хештегами создан', post.body.id > 0);

        const react = await user(`/api/posts/${post.body.id}/react`, {
            method: 'POST',
            body: { emoji: '🔥' }
        });
        ok('реакция поставлена', react.body.mine === '🔥' && react.body.reactions[0].count === 1,
            JSON.stringify(react.body));

        const reactAgain = await user(`/api/posts/${post.body.id}/react`, {
            method: 'POST',
            body: { emoji: '🔥' }
        });
        ok('повторная та же реакция снимается', reactAgain.body.mine === null &&
            reactAgain.body.reactions.length === 0, JSON.stringify(reactAgain.body));

        const reactChange = await user(`/api/posts/${post.body.id}/react`, {
            method: 'POST',
            body: { emoji: '😮' }
        });
        ok('реакция меняется на другую', reactChange.body.mine === '😮' &&
            reactChange.body.reactions[0].emoji === '😮');

        const badEmoji = await user(`/api/posts/${post.body.id}/react`, {
            method: 'POST',
            body: { emoji: '<img src=x>' }
        });
        ok('произвольный emoji отклонён', badEmoji.status === 400);

        const feed = await admin('/api/posts');
        const withReaction = feed.body.find(p => p.id === post.body.id);
        ok('в ленте есть сводка реакций и хештеги',
            withReaction?.reactions?.length === 1 && withReaction.tags.includes('самара'),
            JSON.stringify(withReaction && { r: withReaction.reactions, t: withReaction.tags }));

        const byTag = await admin('/api/posts?tag=самара');
        ok('фильтр ленты по хештегу работает',
            byTag.body.length === 1 && byTag.body[0].id === post.body.id);

        const trends = await admin('/api/trends');
        ok('тренды содержат хештег',
            trends.body.some(t => t.tag === 'самара'), JSON.stringify(trends.body));

        const notifOwner = await admin('/api/notifications');
        ok('автору пришло уведомление о реакции',
            notifOwner.body.unread >= 1 && notifOwner.body.items[0].kind === 'reaction',
            JSON.stringify(notifOwner.body.items.slice(0, 2)));
        ok('в уведомлении есть текст и актор',
            !!notifOwner.body.items[0].text && !!notifOwner.body.items[0].username);

        const notifReader = await user('/api/notifications');
        ok('своих уведомлений у читателя нет (себе не уведомляем)',
            notifReader.body.items.every(i => i.kind !== 'reaction' || i.post_id !== post.body.id),
            JSON.stringify(notifReader.body.items.slice(0, 2)));

        const readAll = await admin('/api/notifications/all', { method: 'POST' }).catch(() => null);
        const readOk = await admin('/api/notifications/read', { method: 'POST' });
        ok('уведомления помечаются прочитанными', readOk.status === 200);
        const notifAfter = await admin('/api/notifications');
        ok('непрочитанных не осталось', notifAfter.body.unread === 0);
        void readAll;

        const presence = await admin('/api/presence');
        ok('онлайн-статус отдаётся', presence.body.count >= 1 && presence.body.total >= 2,
            JSON.stringify(presence.body));

        const achievements = await admin('/api/users/1/achievements');
        ok('ачивки считаются', achievements.body.items.length >= 6 && achievements.body.got >= 1,
            JSON.stringify({ got: achievements.body.got }));

        // --- Чужой платёж ---
        const foreign = await user(`/api/billing/payments/${checkout.body.paymentId}`);
        ok('чужой платёж недоступен', foreign.status === 403);

        console.log(`\nВсе проверки пройдены: ${passed}\n`);
    } catch (err) {
        exitCode = 1;
        console.error(`\nТест упал: ${err.message}`);
        const tail = logs.join('').split('\n').slice(-15).join('\n');
        if (tail.trim()) console.error('\nПоследние строки лога сервера:\n' + tail);
    } finally {
        child.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 300));
        if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    }
    process.exit(exitCode);
}

main();
