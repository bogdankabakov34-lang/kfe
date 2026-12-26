// ============================================================================
//  Утилита администрирования пользователей (без веб-интерфейса).
//
//      node scripts/users.js list                  — список пользователей
//      node scripts/users.js admin <логин>         — сделать владельцем
//      node scripts/users.js delete <логин>        — удалить пользователя
//      node scripts/users.js passwd <логин>        — задать новый пароль
//
//  Работает напрямую с базой (DB_PATH), поэтому сервер останавливать не нужно,
//  но при активной работе лучше делать это в паузе.
// ============================================================================

const readline = require('readline');
const sqlite3 = require('sqlite3');
const bcrypt = require('bcryptjs');

const DB_PATH = process.env.DB_PATH || './database.sqlite';
const [command, argument] = process.argv.slice(2);

function open() {
    const db = new sqlite3.Database(DB_PATH);
    db.run('PRAGMA foreign_keys = ON');
    return db;
}

function run(db, sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) return reject(err);
            resolve({ changes: this.changes });
        });
    });
}

function all(db, sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows));
    });
}

async function ask(question) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise(resolve => rl.question(question, answer => {
        rl.close();
        resolve(answer);
    }));
}

async function main() {
    const db = open();

    if (!command || command === 'list') {
        const users = await all(db, `
            SELECT u.id, u.username, u.fullname, u.email, u.is_admin,
                   (u.pro_until > datetime('now')) AS is_pro, u.pro_until,
                   (SELECT COUNT(*) FROM posts WHERE user_id = u.id) AS posts,
                   (SELECT COUNT(*) FROM follows WHERE followee_id = u.id) AS followers
            FROM users u ORDER BY u.id
        `);
        if (!users.length) {
            console.log('Пользователей пока нет — первый зарегистрированный станет владельцем.');
        } else {
            console.log('id  логин            имя                 админ  Pro  посты  подписчики  email');
            for (const u of users) {
                console.log(
                    String(u.id).padEnd(3),
                    u.username.padEnd(16),
                    String(u.fullname).slice(0, 19).padEnd(20),
                    (u.is_admin ? 'да' : '—').padEnd(6),
                    (u.is_pro ? 'да' : '—').padEnd(4),
                    String(u.posts).padEnd(6),
                    String(u.followers).padEnd(11),
                    u.email
                );
            }
        }
        db.close();
        return;
    }

    if (!argument) {
        console.error(`Укажите логин: node scripts/users.js ${command} <логин>`);
        db.close();
        process.exit(1);
    }

    const user = await all(db, 'SELECT id, username FROM users WHERE username = ?', [argument]);
    if (!user.length) {
        console.error(`Пользователь «${argument}» не найден`);
        db.close();
        process.exit(1);
    }
    const id = user[0].id;

    if (command === 'admin') {
        await run(db, 'UPDATE users SET is_admin = 1 WHERE id = ?', [id]);
        console.log(`«${argument}» теперь владелец платформы (доступ к отчёту по доходам).`);
    } else if (command === 'delete') {
        const answer = await ask(`Удалить «${argument}» вместе с постами и сообществами? Введите "да": `);
        if (answer.trim().toLowerCase() !== 'да') {
            console.log('Отменено.');
            db.close();
            return;
        }
        await run(db, 'DELETE FROM users WHERE id = ?', [id]);
        console.log(`«${argument}» удалён. Если это был последний владелец — назначьте нового: node scripts/users.js admin <логин>`);
    } else if (command === 'passwd') {
        const password = await ask('Новый пароль (8+ символов): ');
        if (!password || password.length < 8) {
            console.error('Слишком короткий пароль');
            db.close();
            process.exit(1);
        }
        const hash = await bcrypt.hash(password, 10);
        await run(db, 'UPDATE users SET password = ? WHERE id = ?', [hash, id]);
        console.log(`Пароль «${argument}» обновлён.`);
    } else {
        console.error('Неизвестная команда. Доступно: list, admin, delete, passwd');
    }

    db.close();
}

main().catch(err => {
    console.error('Ошибка:', err.message);
    process.exit(1);
});
