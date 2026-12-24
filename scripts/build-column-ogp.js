/**
 * コラム詳細ページに OGP・Xカードの meta タグを自動で書き込む（Netlify のビルド時に実行）
 *
 * 使い方: node scripts/build-column-ogp.js [サイトのルート]（省略時はリポジトリのルート）
 *         netlify.toml の build.command から毎デプロイ実行される。
 *
 * 仕組み:
 *   - column/index.html（コラム一覧）のカードから「コラムのフォルダ名 → サムネイル画像」を読み取る
 *   - column/{slug}/index.html の <title> と meta description から og:title / og:description を作る
 *   - og:image / twitter:image にはサムネイルの絶対URL、twitter:card は summary_large_image
 *   - 書き込む範囲は「OGP 自動生成」のコメントで囲み、毎回この範囲だけを作り直す（何度実行しても同じ結果）
 *
 * 触らないもの:
 *   - column/ 以外のページ（イベントページなど）
 *   - <title>・meta description・canonical・GA4 など既存のタグ
 *   - 自動生成の範囲の外に og:image を手で書いたページ（手書きを優先してスキップ）
 *
 * 失敗してもデプロイを止めないよう、エラーは警告として表示して終了コード 0 で終わる。
 * 依存ライブラリなし（Node 標準モジュールのみ）。
 */

const fs = require('fs');
const path = require('path');

const SITE_URL = 'https://koei-con-dx.jp';
const SITE_NAME = '株式会社興栄コンサルタント kintone導入・活用支援';
const TITLE_SUFFIX = ' | コラム | 株式会社興栄コンサルタント';
const BEGIN = '<!-- OGP・Xカード（自動生成: scripts/build-column-ogp.js。手で編集しない） -->';
const END = '<!-- /OGP・Xカード（自動生成） -->';

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const columnDir = path.join(root, 'column');

function warn(msg) {
    console.warn(`[column-ogp] 警告: ${msg}`);
}

// 属性値として安全に出力する（元が HTML の文字なので、既存の &xxx; はそのまま残す）
function attr(s) {
    return s
        .replace(/&(?![a-zA-Z]+;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// 画像ファイルの幅・高さ（PNG / JPEG）。読めなければ null
function imageSize(file) {
    const b = fs.readFileSync(file);
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) {
        return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
        let i = 2;
        while (i + 9 < b.length) {
            if (b[i] !== 0xff) { i++; continue; }
            const marker = b[i + 1];
            if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
                return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
            }
            i += 2 + b.readUInt16BE(i + 2);
        }
    }
    return null;
}

// コラム一覧から「slug → サムネイル画像のパス（サイトのルートから）」を作る
function readThumbnails() {
    const html = fs.readFileSync(path.join(columnDir, 'index.html'), 'utf8');
    const map = new Map();
    // カードは <a href="{slug}/index.html"> ～ 次の <a href=" までの間にサムネイルの <img> がある
    const parts = html.split('<a href="').slice(1);
    for (const part of parts) {
        const slug = (part.match(/^([^"\/]+)\/index\.html"/) || [])[1];
        if (!slug || map.has(slug)) continue;
        const img = (part.match(/<img\b[^>]*\bsrc="\.\.\/(images\/[^"]+)"/) || [])[1];
        if (img) map.set(slug, img);
    }
    return map;
}

function buildBlock({ title, description, slug, imagePath, size }) {
    const imageUrl = `${SITE_URL}/${imagePath.split('/').map(encodeURIComponent).join('/')}`;
    const lines = [
        BEGIN,
        `<meta property="og:title" content="${attr(title)}">`,
        `<meta property="og:description" content="${attr(description)}">`,
        `<meta property="og:url" content="${SITE_URL}/column/${slug}/">`,
        '<meta property="og:type" content="article">',
        `<meta property="og:site_name" content="${SITE_NAME}">`,
        `<meta property="og:image" content="${imageUrl}">`,
    ];
    if (size) {
        lines.push(`<meta property="og:image:width" content="${size.width}">`);
        lines.push(`<meta property="og:image:height" content="${size.height}">`);
    }
    lines.push(
        '<meta property="og:locale" content="ja_JP">',
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:title" content="${attr(title)}">`,
        `<meta name="twitter:description" content="${attr(description)}">`,
        `<meta name="twitter:image" content="${imageUrl}">`,
        END,
    );
    return lines.map((l) => '    ' + l).join('\n');
}

function processColumn(slug, imagePath) {
    const file = path.join(columnDir, slug, 'index.html');
    const html = fs.readFileSync(file, 'utf8');
    const eol = html.includes('\r\n') ? '\r\n' : '\n';

    const beginAt = html.indexOf(BEGIN);
    const endAt = html.indexOf(END);
    const hasBlock = beginAt !== -1 && endAt > beginAt;
    const outside = hasBlock ? html.slice(0, beginAt) + html.slice(endAt + END.length) : html;
    if (/<meta\s+property="og:image"/.test(outside)) {
        return 'スキップ（手書きの og:image あり）';
    }

    const headEnd = html.indexOf('</head>');
    const head = html.slice(0, headEnd === -1 ? html.length : headEnd);
    const rawTitle = (head.match(/<title>([\s\S]*?)<\/title>/) || [])[1];
    const description = (head.match(/<meta\s+name="description"\s+content="([^"]*)"/) || [])[1];
    if (!rawTitle || description === undefined) {
        warn(`${slug}: <title> か meta description が見つからないためスキップ`);
        return 'スキップ（title / description なし）';
    }
    const title = rawTitle.trim().replace(/\s+/g, ' ').split(TITLE_SUFFIX)[0];

    const imageFile = path.join(root, imagePath);
    if (!fs.existsSync(imageFile)) {
        warn(`${slug}: サムネイル ${imagePath} が存在しないためスキップ`);
        return 'スキップ（画像なし）';
    }
    let size = null;
    try { size = imageSize(imageFile); } catch (e) { /* サイズ不明でも続行 */ }

    const block = buildBlock({ title, description, slug, imagePath, size }).replace(/\n/g, eol);

    let out;
    if (hasBlock) {
        // 既存の自動生成範囲だけを作り直す（行頭のインデントは block 側に含む）
        const lineStart = html.lastIndexOf('\n', beginAt) + 1;
        out = html.slice(0, lineStart) + block + html.slice(endAt + END.length);
    } else {
        // meta description の行の直後に挿入（無ければ </head> の直前）
        const m = /^[ \t]*<meta\s+name="description"[^>]*>[ \t]*\r?\n/m.exec(html);
        const at = m ? m.index + m[0].length : html.lastIndexOf('\n', headEnd) + 1;
        out = html.slice(0, at) + eol + block + eol + html.slice(at);
    }
    if (out === html) return '変更なし';
    fs.writeFileSync(file, out);
    return hasBlock ? '更新' : '追加';
}

function main() {
    if (!fs.existsSync(path.join(columnDir, 'index.html'))) {
        warn('column/index.html が見つからないため何もしません');
        return;
    }
    const thumbs = readThumbnails();
    const slugs = fs.readdirSync(columnDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(columnDir, d.name, 'index.html')))
        .map((d) => d.name)
        .sort();

    for (const slug of slugs) {
        const imagePath = thumbs.get(slug);
        if (!imagePath) {
            warn(`${slug}: コラム一覧にサムネイルがないためスキップ`);
            continue;
        }
        try {
            console.log(`[column-ogp] ${slug}: ${processColumn(slug, imagePath)} (${imagePath})`);
        } catch (e) {
            warn(`${slug}: ${e.message}`);
        }
    }
}

try {
    main();
} catch (e) {
    warn(`処理を中断しました: ${e.message}`);
}
process.exit(0);
