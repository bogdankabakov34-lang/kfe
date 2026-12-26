// ============================================================================
//  Приведение сети в рабочее состояние.
//
//      node scripts/launch.js [http://localhost:3000]
//
//  Скрипт идемпотентный: повторный запуск ничего не дублирует — он проверяет,
//  что уже есть, и добавляет только недостающее. В конце печатает отчёт
//  о состоянии сети: пользователи, контент, сообщества, деньги.
// ============================================================================

// На боевом сервере демо-аккаунты с общеизвестным паролем — это дыра.
if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
    console.error('Стоп: NODE_ENV=production. Скрипт создаёт демо-аккаунты с паролем demo1234.');
    console.error('Для боевого сервера зарегистрируйте свой аккаунт через сайт (первый станет владельцем).');
    console.error('Если демо всё же нужно осознанно: добавьте флаг --force');
    process.exit(1);
}

const BASE = (process.argv[2] || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = 'demo1234';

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

async function ensureUser({ username, fullname, email }) {
    const client = makeClient();
    try {
        await client('/api/register', {
            method: 'POST',
            body: { username, fullname, email, password: PASSWORD }
        });
    } catch (err) {
        if (!/занят|UNIQUE/i.test(err.message)) throw err;
    }
    await client('/api/login', { method: 'POST', body: { login: username, password: PASSWORD } });
    const me = await client('/api/me');
    return { client, me };
}

async function ensureCommunity({ client, name, description, isPrivate, password }) {
    const list = await client('/api/communities');
    const existing = list.find(c => c.name === name);
    if (existing) {
        const data = await client(`/api/communities/${existing.id}`);
        if (!data.community.is_member) {
            if (isPrivate) {
                await client(`/api/communities/${existing.id}/join-with-password`, {
                    method: 'POST',
                    body: { password }
                });
            } else {
                await client(`/api/communities/${existing.id}/join`, { method: 'POST' });
            }
        }
        return { id: existing.id, created: false };
    }
    const created = await client('/api/communities', {
        method: 'POST',
        body: { name, description, is_private: !!isPrivate, password: password || null }
    });
    return { id: created.id, created: true };
}

async function main() {
    console.log(`Приводим сеть в рабочее состояние: ${BASE}\n`);

    // 1. Аккаунты
    const anna = await ensureUser({ username: 'anna', fullname: 'Анна Ковалёва', email: 'anna@demo.ru' });
    const bruno = await ensureUser({ username: 'bruno', fullname: 'Бруно Ли', email: 'bruno@demo.ru' });
    const vera = await ensureUser({ username: 'vera', fullname: 'Вера Соколова', email: 'vera@demo.ru' });
    console.log(`  ✓ аккаунты готовы (владелец: anna, is_admin=${anna.me.is_admin})`);

    // 2. Сообщества
    const communities = [
        {
            owner: anna, name: 'Самара: город и люди',
            description: 'Что происходит в городе: события, транспорт, новости районов.',
            isPrivate: false
        },
        {
            owner: bruno, name: 'Кофейни и еда',
            description: 'Подборки мест, обжарка, домашние рецепты. Делимся находками.',
            isPrivate: false
        },
        {
            owner: vera, name: 'Клуб авторов',
            description: 'Закрытое сообщество для тех, кто пишет и ведёт проекты.',
            isPrivate: true, password: 'kablan2026'
        }
    ];

    for (const c of communities) {
        const result = await ensureCommunity({
            client: c.owner.client,
            name: c.name,
            description: c.description,
            isPrivate: c.isPrivate,
            password: c.password
        });
        console.log(`  ${result.created ? '+' : '='} сообщество «${c.name}»${c.isPrivate ? ' (закрытое)' : ''}`);

        // Пост в сообществе — только если там ещё пусто
        const data = await c.owner.client(`/api/communities/${result.id}`);
        if (!data.posts.length) {
            await c.owner.client(`/api/communities/${result.id}/posts`, {
                method: 'POST',
                body: {
                    content: c.isPrivate
                        ? 'Первое сообщение клуба: правила, планы и разбор текстов по четвергам. #клуб'
                        : `Открыли сообщество «${c.name}». Пишите, что стоит добавить. #сообщество`
                }
            });
        }
    }

    // 3. Переписка
    const dialogs = await bruno.client('/api/messages/dialogs');
    if (!dialogs.length) {
        await bruno.client('/api/messages', {
            method: 'POST',
            body: { to_user_id: anna.me.id, content: 'Привет! Подскажи, как попасть в клуб авторов?' }
        });
        await anna.client('/api/messages', {
            method: 'POST',
            body: { to_user_id: bruno.me.id, content: 'Привет! Напиши Вере, она ведёт клуб. Пароль в описании сообщества.' }
        });
        await vera.client('/api/messages', {
            method: 'POST',
            body: { to_user_id: bruno.me.id, content: 'Пароль от клуба — kablan2026. Жду твой текст на разбор.' }
        });
        console.log('  ✓ переписка создана (3 сообщения)');
    } else {
        console.log(`  = переписка уже есть (${dialogs.length} диалогов)`);
    }

    // 4. Отчёт о состоянии
    const stats = await anna.client('/api/owner/stats');
    const presence = await anna.client('/api/presence');
    const feed = await anna.client('/api/posts');
    const trends = await anna.client('/api/trends');
    const notifications = await anna.client('/api/notifications');
    const health = await (await fetch(BASE + '/api/health')).json();
    const allCommunities = await anna.client('/api/communities');

    console.log('\n=== Состояние сети ===');
    console.log(`  здоровье сервера:      ${health.status}, база: ${health.db ? 'ок' : 'ошибка'}, платежи: ${health.payments}`);
    console.log(`  пользователей:         ${stats.users.total} (Pro: ${stats.users.pro})`);
    console.log(`  постов в ленте:        ${feed.length}`);
    console.log(`  сообществ:             ${allCommunities.length}`);
    console.log(`  хештегов в трендах:    ${trends.length}`);
    console.log(`  онлайн за 3 минуты:    ${presence.count}`);
    console.log(`  уведомлений у anna:    ${notifications.items.length} (непрочитанных: ${notifications.unread})`);
    console.log(`  выручка (демо):        ${(stats.revenue.total / 100).toFixed(0)} ₽ ` +
        `[Pro ${(stats.revenue.pro / 100).toFixed(0)} ₽, реклама ${(stats.revenue.ads / 100).toFixed(0)} ₽, ` +
        `комиссия с донатов ${(stats.revenue.tipsFee / 100).toFixed(0)} ₽]`);
    console.log(`  к выплате авторам:     ${(stats.payouts.owedToAuthors / 100).toFixed(0)} ₽`);

    console.log('\n=== Входы ===');
    console.log(`  anna  / ${PASSWORD}  — владелец, видит «Доходы платформы»`);
    console.log(`  bruno / ${PASSWORD}  — обычный пользователь, видит рекламу`);
    console.log(`  vera  / ${PASSWORD}  — Pro-подписка, рекламы не видит`);
    console.log(`  пароль закрытого клуба: kablan2026\n`);
}

main().catch(err => {
    console.error('\nНе удалось привести сеть в рабочее состояние:', err.message);
    console.error('Проверьте, что сервер запущен по адресу', BASE);
    process.exit(1);
});
