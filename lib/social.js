// ============================================================================
//  Социальные механики: реакции, уведомления, хештеги/тренды, ачивки, онлайн.
// ============================================================================

const { safe } = require('./db-utils');

// Набор доступных реакций. Один пользователь — одна реакция на пост
// (как лайк, только с выбором эмоции).
const EMOJIS = ['❤️', '🔥', '😂', '😮', '👏', '💡'];

// Хештеги: буквы (включая кириллицу), цифры и подчёркивание, от 2 символов.
const TAG_RE = /#([\p{L}\p{N}_]{2,30})/gu;

function extractTags(content) {
    const tags = new Set();
    for (const match of String(content || '').matchAll(TAG_RE)) {
        tags.add(match[1].toLowerCase());
        if (tags.size >= 10) break;
    }
    return [...tags];
}

// Уведомление создаётся «выстрелил и забыл»: если запись не удалась,
// это не должно ломать основное действие пользователя.
function notify(db, { userId, actorId, kind, postId = null }) {
    if (!userId || Number(userId) === Number(actorId)) return;
    db.run(
        `INSERT INTO notifications (user_id, actor_id, kind, post_id) VALUES (?, ?, ?, ?)`,
        [userId, actorId, kind, postId],
        () => {}
    );
}

const KIND_LABELS = {
    reaction: 'оценил ваш пост',
    comment: 'прокомментировал ваш пост',
    follow: 'подписался на вас',
    tip: 'поддержал вас донатом'
};

function createSocial({ app, db, dbq, safe }) {
    // --- Реакции ---
    app.post('/api/posts/:id/react', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const me = req.session.userId;
        const postId = Number(req.params.id);
        const emoji = String(req.body.emoji || EMOJIS[0]);
        if (!EMOJIS.includes(emoji)) return res.status(400).json({ error: 'Неизвестная реакция' });

        const post = await dbq.get('SELECT user_id FROM posts WHERE id = ?', [postId]);
        if (!post) return res.status(404).json({ error: 'Пост не найден' });

        const existing = await dbq.get(
            'SELECT id, emoji FROM post_reactions WHERE user_id = ? AND post_id = ?',
            [me, postId]
        );

        let mine = emoji;
        if (existing && existing.emoji === emoji) {
            await dbq.run('DELETE FROM post_reactions WHERE id = ?', [existing.id]);
            mine = null;
        } else if (existing) {
            await dbq.run('UPDATE post_reactions SET emoji = ? WHERE id = ?', [emoji, existing.id]);
            notify(db, { userId: post.user_id, actorId: me, kind: 'reaction', postId });
        } else {
            await dbq.run(
                'INSERT INTO post_reactions (user_id, post_id, emoji) VALUES (?, ?, ?)',
                [me, postId, emoji]
            );
            notify(db, { userId: post.user_id, actorId: me, kind: 'reaction', postId });
        }

        const summary = await dbq.all(
            `SELECT emoji, COUNT(*) AS count FROM post_reactions
             WHERE post_id = ? GROUP BY emoji ORDER BY count DESC, emoji ASC`,
            [postId]
        );
        res.json({ reactions: summary, mine });
    }));

    // --- Уведомления ---
    app.get('/api/notifications', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const items = await dbq.all(
            `SELECT n.id, n.kind, n.post_id, n.is_read, n.created_at,
                    u.id AS actor_id, u.username, u.fullname, u.avatar,
                    (SELECT content FROM posts WHERE id = n.post_id) AS post_content
             FROM notifications n JOIN users u ON n.actor_id = u.id
             WHERE n.user_id = ?
             ORDER BY n.id DESC LIMIT 30`,
            [req.session.userId]
        );
        const unread = items.filter(i => !i.is_read).length;
        res.json({
            unread,
            items: items.map(i => ({
                ...i,
                text: `${i.fullname} ${KIND_LABELS[i.kind] || 'что-то сделал'}`,
                post_content: i.post_content ? String(i.post_content).slice(0, 80) : null
            }))
        });
    }));

    app.post('/api/notifications/read', safe(async (req, res) => {
        if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
        const id = req.body && req.body.id ? Number(req.body.id) : null;
        if (id) {
            await dbq.run(
                'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
                [id, req.session.userId]
            );
        } else {
            await dbq.run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.session.userId]);
        }
        res.json({ ok: true });
    }));

    // --- Тренды (хештеги за неделю) ---
    app.get('/api/trends', safe(async (req, res) => {
        const tags = await dbq.all(
            `SELECT t.tag, COUNT(*) AS posts,
                    SUM((SELECT COUNT(*) FROM post_reactions r WHERE r.post_id = t.post_id)) AS reactions
             FROM post_tags t JOIN posts p ON p.id = t.post_id
             WHERE p.created_at > datetime('now', '-7 days')
             GROUP BY t.tag
             ORDER BY reactions DESC, posts DESC
             LIMIT 8`
        );
        res.json(tags);
    }));

    // --- Кто сейчас на сайте ---
    app.get('/api/presence', safe(async (req, res) => {
        const users = await dbq.all(
            `SELECT id, username, fullname, avatar FROM users
             WHERE last_seen > datetime('now', '-3 minutes')
             ORDER BY last_seen DESC LIMIT 12`
        );
        const total = await dbq.get('SELECT COUNT(*) AS c FROM users');
        res.json({ online: users, count: users.length, total: total.c });
    }));

    // --- Ачивки профиля ---
    app.get('/api/users/:id/achievements', safe(async (req, res) => {
        const userId = Number(req.params.id);
        const user = await dbq.get(
            `SELECT id, (pro_until > datetime('now')) AS is_pro FROM users WHERE id = ?`,
            [userId]
        );
        if (!user) return res.status(404).json({ error: 'Пользователь не найден' });

        const posts = await dbq.get('SELECT COUNT(*) AS c FROM posts WHERE user_id = ?', [userId]);
        const reactions = await dbq.get(
            `SELECT COUNT(*) AS c FROM post_reactions r
             JOIN posts p ON p.id = r.post_id WHERE p.user_id = ?`,
            [userId]
        );
        const followers = await dbq.get('SELECT COUNT(*) AS c FROM follows WHERE followee_id = ?', [userId]);
        const tips = await dbq.get(
            `SELECT COALESCE(SUM(net), 0) AS s FROM tips WHERE to_user_id = ? AND status = 'succeeded'`,
            [userId]
        );
        const communities = await dbq.get('SELECT COUNT(*) AS c FROM communities WHERE creator_id = ?', [userId]);

        const items = [
            { id: 'first_post', emoji: '✍️', title: 'Первый пост', got: posts.c >= 1 },
            { id: 'ten_posts', emoji: '📚', title: '10 постов', got: posts.c >= 10 },
            { id: 'liked', emoji: '❤️', title: 'Получал реакции', got: reactions.c >= 1 },
            { id: 'popular', emoji: '🔥', title: '100 реакций', got: reactions.c >= 100 },
            { id: 'followers', emoji: '🌟', title: '10 подписчиков', got: followers.c >= 10 },
            { id: 'club', emoji: '🏛', title: 'Основал сообщество', got: communities.c >= 1 },
            { id: 'patron', emoji: '💎', title: 'Получал донаты', got: tips.s > 0 },
            { id: 'pro', emoji: '👑', title: 'Pro-подписчик', got: !!user.is_pro }
        ];
        res.json({ items, got: items.filter(i => i.got).length });
    }));
}

module.exports = { createSocial, notify, extractTags, EMOJIS };
