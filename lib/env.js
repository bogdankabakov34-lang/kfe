// ============================================================================
//  Загрузка переменных из .env без внешних зависимостей.
//  Уже заданные в окружении значения НЕ перезаписываются — на хостинге
//  переменные панели главнее файла.
// ============================================================================

const fs = require('fs');
const path = require('path');

function loadEnv(file = path.join(process.cwd(), '.env')) {
    if (!fs.existsSync(file)) return false;

    const content = fs.readFileSync(file, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;

        const eq = line.indexOf('=');
        if (eq === -1) continue;

        const key = line.slice(0, eq).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

        let value = line.slice(eq + 1).trim();
        // Снимаем кавычки, если значение в них завёрнуто
        if ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        if (process.env[key] === undefined) process.env[key] = value;
    }
    return true;
}

module.exports = { loadEnv };
