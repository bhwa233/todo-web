import { currentRole } from '@/lib/auth';
import { Apps, canAccessApp } from '../../RouterConfig';

export const dynamic = 'force-dynamic';

const appLinks = Apps.filter(app => canAccessApp(app, 'admin')).map(app =>
  `<a href="${app.url}"${app.url === '/pane' ? ' aria-current="true"' : ''}>${app.name}</a>`,
).join('');
const icon = (name: string) => `<svg aria-hidden="true" class="icon icon-${name}"><use href="/pane-assets/icons.svg#${name}"></use></svg>`;

const document = `<!doctype html>
<html lang="zh-CN" class="dark">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <title>Pane</title>
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="stylesheet" href="/own-theme.css">
    <link rel="stylesheet" href="/pane-assets/pane.css">
    <script src="/pane-assets/theme.js"></script>
    <script type="module" src="/pane-assets/pane.mjs"></script>
  </head>
  <body>
    <header class="site-header">
      <details class="header-menu">
        <summary class="button button-outline button-icon" aria-label="应用" title="应用">${icon('grid')}</summary>
        <nav class="app-menu" aria-label="站内功能">
          <a href="/">首页</a>
          ${appLinks}
        </nav>
      </details>
      <h1>Pane</h1>
      <details class="header-menu header-theme">
        <summary class="button button-outline button-icon" aria-label="主题" title="主题">${icon('sun')}${icon('moon')}</summary>
        <div class="menu-panel" aria-label="主题">
          <button type="button" data-theme="light">Light</button>
          <button type="button" data-theme="dark">Dark</button>
          <button type="button" data-theme="system">System</button>
        </div>
      </details>
      <button id="logout" type="button" class="button button-outline button-icon" aria-label="退出登录" title="退出登录">${icon('logout')}</button>
    </header>
    <main>
      <div class="toolbar page-toolbar">
        <nav class="tabs" aria-label="Pane">
          <a href="/pane/notes" id="notes">便签</a>
          <a href="/pane/clipboard" id="clipboard">剪贴板</a>
        </nav>
        <div class="controls">
          <button id="refresh" type="button" class="button button-outline" title="刷新当前内容">${icon('refresh')}刷新</button>
          <button id="manage" type="button" class="button button-outline">${icon('settings')}设备与密钥</button>
        </div>
      </div>
      <p id="status" role="status"></p>
      <section id="content" aria-label="同步内容" hidden></section>
    </main>
    <dialog id="management" aria-labelledby="management-title">
      <div class="toolbar dialog-header">
        <h2 id="management-title">设备与密钥</h2>
        <form method="dialog"><button class="button button-outline button-icon" type="submit" aria-label="关闭" title="关闭">${icon('close')}</button></form>
      </div>
      <div class="dialog-body">
        <div class="controls">
          <button id="pair" type="button" class="button button-primary">生成配对码</button>
          <button id="devices" type="button" class="button button-outline">查看设备</button>
        </div>
        <p id="pairing" aria-live="polite"></p>
        <p id="device-status" role="status"></p>
        <ul id="device-list"></ul>
        <details>
          <summary>同步密钥恢复</summary>
          <form id="rewrap">
            <label for="previous">上次加密同步密钥时使用的密码</label>
            <input type="password" id="previous" autocomplete="off" required>
            <button type="submit" class="button button-primary">更新同步密钥</button>
          </form>
        </details>
      </div>
    </dialog>
    <dialog id="preview" aria-labelledby="preview-title">
      <div class="toolbar dialog-header">
        <h2 id="preview-title">剪贴板原图</h2>
        <form method="dialog"><button class="button button-outline button-icon" type="submit" aria-label="关闭预览" title="关闭预览">${icon('close')}</button></form>
      </div>
      <img alt="剪贴板原图">
      <div class="toolbar preview-actions">
        <a class="button button-outline" download="clipboard.png">${icon('download')}下载原图</a>
      </div>
    </dialog>
  </body>
</html>`;

export async function GET(request: Request, { params }: { params: Promise<{ view?: string[] }> }) {
  const view = (await params).view ?? [];
  if (view.length > 1 || view.some(part => part !== 'notes' && part !== 'clipboard'))
    return new Response(null, { status: 404 });
  if (await currentRole() !== 'admin') return Response.redirect(new URL('/login', request.url));
  return new Response(document, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  } });
}
