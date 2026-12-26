// ============================================================================
//  Демо-данные для показа интерфейса: пользователи, посты, Pro-подписка,
//  активная рекламная кампания и пара донатов.
//
//  Запуск (сервер должен быть уже поднят):
//      node scripts/demo-seed.js [http://localhost:3000]
//
//  Скрипт работает через публичный API, поэтому заодно проверяет, что
//  настоящие HTTP-сценарии проходят целиком.
// ============================================================================

// На боевом сервере демо-аккаунты с общеизвестным паролем — это дыра.
if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
    console.error('Стоп: NODE_ENV=production. Скрипт создаёт демо-аккаунты с паролем demo1234.');
    console.error('Для боевого сервера зарегистрируйте свой аккаунт через сайт (первый станет владельцем).');
    console.error('Если демо всё же нужно осознанно: добавьте флаг --force');
    process.exit(1);
}

const BASE = (process.argv[2] || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');

function makeClient() {
    let cookie = '';
    return async function request(pathname, { method = 'GET', body } = {}) {
        const res = await fetch(BASE + pathname, {
            method,
            headers: {
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...(cookie ? { Cookie: cookie } : {})
            },
            body: body ? JSON.stringify(body) : undefined
        });
        const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        if (setCookies.length) cookie = setCookies.map(c => c.split(';')[0]).join('; ');
        const text = await res.text();
        let json;
        try { json = JSON.parse(text); } catch { json = text; }
        if (!res.ok) throw new Error(`${method} ${pathname} → ${res.status}: ${JSON.stringify(json)}`);
        return json;
    };
}

const PASSWORD = 'demo1234';

async function ensureUser({ username, fullname, email }) {
    const client = makeClient();
    await client('/api/register', {
        method: 'POST',
        body: { username, fullname, email, password: PASSWORD }
    }).catch(async err => {
        // Пользователь уже есть — это нормально, просто входим.
        if (!String(err.message).includes('занят')) throw err;
    });
    await client('/api/login', { method: 'POST', body: { login: username, password: PASSWORD } });
    const me = await client('/api/me');
    return { client, me };
}

async function main() {
    console.log(`Демо-данные → ${BASE}\n`);

    const owner = await ensureUser({ username: 'anna', fullname: 'Анна Ковалёва', email: 'anna@demo.ru' });
    const bruno = await ensureUser({ username: 'bruno', fullname: 'Бруно Ли', email: 'bruno@demo.ru' });
    const vera = await ensureUser({ username: 'vera', fullname: 'Вера Соколова', email: 'vera@demo.ru' });

    console.log(`  ✓ пользователи: anna (владелец: ${owner.me.is_admin}), bruno, vera`);

    // Посты
    const posts = [
        [owner, 'Запустили KABLAN — соцсеть, где автора можно поддержать донатом, а не только лайком. #запуск #сообщество'],
        [bruno, 'Собрал подборку кофеен в Самаре: три места, где варят на зерне местной обжарки. #самара #кофе'],
        [vera, 'Написала гайд «как вести сообщество без выгорания». Выложу в закрытом клубе. #сообщество #гайд'],
        [bruno, 'Кто-нибудь пробовал продвигать локальный бизнес через объявления прямо в ленте? #маркетинг'],
        [owner, '**Важно:** реакции теперь не только лайк — можно поставить 🔥, 😂 или 💡. Попробуйте на этом посте.'],
        [vera, 'Утро в Самаре начинается с кофе на Ленинградской. #самара #кофе']
    ];
    for (const [user, text] of posts) {
        await user.client('/api/posts', { method: 'POST', body: { content: text } });
    }
    console.log(`  ✓ постов добавлено: ${posts.length}`);

    // Подписки
    await bruno.client(`/api/users/${owner.me.id}/follow`, { method: 'POST' });
    await vera.client(`/api/users/${owner.me.id}/follow`, { method: 'POST' });
    await owner.client(`/api/users/${bruno.me.id}/follow`, { method: 'POST' });
    console.log('  ✓ подписки добавлены');

    // Реакции и комментарии: так в интерфейсе сразу видны сводки реакций,
    // уведомления и тренды.
    const feed = await owner.client('/api/posts');
    const others = feed.filter(p => p.user_id !== owner.me.id);
    const emojis = ['🔥', '😂', '❤️', '💡', '👏'];
    for (let i = 0; i < others.length; i++) {
        const post = others[i];
        await owner.client(`/api/posts/${post.id}/react`, {
            method: 'POST',
            body: { emoji: emojis[i % emojis.length] }
        });
    }
    const ownerPosts = feed.filter(p => p.user_id === owner.me.id);
    for (let i = 0; i < ownerPosts.length; i++) {
        const post = ownerPosts[i];
        await bruno.client(`/api/posts/${post.id}/react`, {
            method: 'POST',
            body: { emoji: emojis[i % emojis.length] }
        });
        await vera.client(`/api/posts/${post.id}/react`, {
            method: 'POST',
            body: { emoji: emojis[(i + 2) % emojis.length] }
        });
    }
    await vera.client(`/api/posts/${ownerPosts[0].id}/comment`, {
        method: 'POST',
        body: { content: 'Поздравляю с запуском! Реакции — огонь 🔥' }
    });
    console.log(`  ✓ реакции: ${others.length + ownerPosts.length * 2}, комментарий: 1`);

    // Pro-подписка (демо-режим: оплата эмулируется)
    const pro = await vera.client('/api/billing/checkout/pro', { method: 'POST', body: { product: 'pro_month' } });
    await vera.client(`/api/billing/mock/confirm/${pro.paymentId}`, { method: 'POST' });
    const proStatus = await vera.client('/api/pro/status');
    console.log(`  ✓ Pro у vera: ${proStatus.active} до ${proStatus.until}`);

    // Рекламная кампания от владельца (её увидят все, кроме Pro и самого автора)
    const campaign = await owner.client('/api/ads/campaigns', {
        method: 'POST',
        body: {
            title: 'Кофейня «Зерно»',
            body: 'Скидка 20% на всё меню до конца недели. Самара, ул. Ленинградская, 12',
            link: 'https://example.com/coffee',
            packageId: 'ads_standard'
        }
    });
    await owner.client(`/api/billing/mock/confirm/${campaign.paymentId}`, { method: 'POST' });
    console.log('  ✓ кампания «Кофейня Зерно» оплачена и активна');

    // Донаты
    const tip1 = await bruno.client('/api/tips', { method: 'POST', body: { to_user_id: owner.me.id, amount: 30000 } });
    await bruno.client(`/api/billing/mock/confirm/${tip1.paymentId}`, { method: 'POST' });
    const tip2 = await vera.client('/api/tips', { method: 'POST', body: { to_user_id: owner.me.id, amount: 10000 } });
    await vera.client(`/api/billing/mock/confirm/${tip2.paymentId}`, { method: 'POST' });
    console.log('  ✓ донаты для anna: 300 ₽ и 100 ₽');

    const stats = await owner.client('/api/owner/stats');
    console.log(
        `\n  Выручка платформы: ${(stats.revenue.total / 100).toFixed(0)} ₽ ` +
        `(Pro ${stats.revenue.pro / 100} ₽, реклама ${stats.revenue.ads / 100} ₽, ` +
        `комиссия с донатов ${stats.revenue.tipsFee / 100} ₽)`
    );
    console.log(`  Вход: anna / ${PASSWORD} (владелец), bruno / ${PASSWORD}, vera / ${PASSWORD} (Pro)\n`);
}

main().catch(err => {
    console.error('\nНе удалось загрузить демо-данные:', err.message);
    console.error('Проверьте, что сервер запущен по адресу', BASE);
    process.exit(1);
});
