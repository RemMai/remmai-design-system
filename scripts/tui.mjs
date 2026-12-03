/**
 * 零依赖终端 UI：颜色、圆角/线条、↑↓ 选择、数字键直达。
 *
 * 仅在真实 TTY 上启用；管道、CI 或 RMDL_NO_TUI=1 时 select() 返回 null，
 * 调用方据此回退到普通文本提示，保证脚本与测试不受影响。
 */
import readline from 'node:readline';
import {createInterface} from 'node:readline/promises';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR_LINE = '\x1b[2K';
const ENTER_ALT_SCREEN = '\x1b[?1049h';
const LEAVE_ALT_SCREEN = '\x1b[?1049l';

function colorsEnabled(stream = process.stdout) {
  return Boolean(stream.isTTY)
    && !process.env.NO_COLOR
    && process.env.TERM !== 'dumb';
}
function paint(code, text) {
  return colorsEnabled() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export const theme = {
  brand: text => paint('1;35', text),
  accent: text => paint('1;36', text),
  good: text => paint('1;32', text),
  warn: text => paint('1;33', text),
  error: text => paint('1;31', text),
  muted: text => paint('90', text),
  bold: text => paint('1', text),
  dim: text => paint('2', text),
  pointer: text => paint('1;36', text),
};

export function isInteractive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function canUseTui() {
  return isInteractive() && process.env.TERM !== 'dumb' && !process.env.RMDL_NO_TUI;
}

/** 进入备用屏幕，隐藏光标；返回是否成功。 */
export function enterFullscreen(output = process.stdout) {
  if (!output.isTTY) return false;
  output.write(`${ENTER_ALT_SCREEN}${HIDE_CURSOR}\x1b[2J\x1b[H`);
  return true;
}

/** 退出备用屏幕并恢复光标。 */
export function leaveFullscreen(output = process.stdout) {
  if (!output.isTTY) return;
  output.write(`${SHOW_CURSOR}${LEAVE_ALT_SCREEN}`);
}

export function intro(version = '') {
  const line = '─'.repeat(Math.min(46, Math.max(30, (process.stdout.columns ?? 60) - 4)));
  console.log(`\n  ${theme.brand('◆ RMDL')} ${theme.muted('RemMai Design Language')}`);
  if (version) console.log(`  ${theme.muted(`rem / remdl · v${version}`)}`);
  console.log(`  ${theme.dim(line)}\n`);
}

export function info(message) {
  console.log(`  ${theme.accent('·')} ${message}`);
}

export function ok(message) {
  console.log(`  ${theme.good('✓')} ${message}`);
}

export function warn(message) {
  console.log(`  ${theme.warn('!')} ${message}`);
}

export function error(message) {
  console.error(`  ${theme.error('×')} ${message}`);
}

function visibleLength(text) {
  return [...text.replace(/\x1b\[[0-9;]*m/g, '')].length;
}

function pad(text, width) {
  return text + ' '.repeat(Math.max(0, width - visibleLength(text)));
}

/** 上下键移动；循环；供 select 与单元测试共用。 */
export function nextIndex(current, length, key) {
  if (!length) return 0;
  if (key === 'up' || key === 'k') return (current - 1 + length) % length;
  if (key === 'down' || key === 'j') return (current + 1) % length;
  if (key === 'home') return 0;
  if (key === 'end') return length - 1;
  return current;
}

function frame({ title, subtitle, options, index, footer }) {
  const labelWidth = Math.max(...options.map(option => visibleLength(option.label)), 1);
  const hintWidth = Math.max(...options.map(option => visibleLength(option.hint ?? '')), 0);
  const lines = [];
  lines.push(`  ${theme.brand('◆ RMDL')} ${theme.muted('·')} ${theme.bold(title)}`);
  if (subtitle) lines.push(`    ${theme.muted(subtitle)}`);
  lines.push(`  ${theme.dim('─'.repeat(46))}`);
  options.forEach((option, at) => {
    const number = String(at + 1);
    const label = pad(option.label, labelWidth);
    const hint = option.hint ? `  ${pad(option.hint, hintWidth)}` : '';
    if (at === index) lines.push(theme.accent(`  ${number}  ${label}${hint}`));
    else lines.push(`  ${theme.muted(number)}  ${label}${theme.muted(hint)}`);
  });
  lines.push(`  ${theme.dim('─'.repeat(46))}`);
  lines.push(`  ${theme.muted(footer ?? '↑/↓ 选择 · Enter 确认 · 数字键直达 · Esc 退出')}`);
  return lines;
}

function clipVisible(text, width) {
  let out = '';
  let visible = 0;
  let index = 0;
  while (index < text.length && visible < width) {
    const ansi = /^\x1b\[[0-9;]*m/.exec(text.slice(index));
    if (ansi) {
      out += ansi[0];
      index += ansi[0].length;
      continue;
    }
    out += text[index];
    visible++;
    index++;
  }
  return index < text.length ? `${out}\x1b[0m` : out;
}

/** 全屏布局：顶部输出内容，底部选项，最底行提示与目录。 */
function drawFullscreen(output, {title, subtitle, options, index, footer, status, content = []}) {
  const rows = Math.max(12, output.rows || 24);
  const columns = Math.max(40, output.columns || 80);
  const capacity = Math.max(3, rows - 7);
  const start = options.length > capacity
    ? Math.min(Math.max(0, index - Math.floor(capacity / 2)), options.length - capacity)
    : 0;
  const visible = options.slice(start, start + capacity);
  const overflow = options.length > capacity;
  const blockHeight = visible.length + (overflow ? 1 : 0);
  const optionsTop = rows - 1 - blockHeight;
  const separatorRow = optionsTop - 1;
  const contentTop = 4;
  const contentHeight = Math.max(0, separatorRow - contentTop);
  let shownContent = content.length > contentHeight ? content.slice(-contentHeight) : content.slice();
  if (content.length > contentHeight && shownContent.length) {
    shownContent[0] = `${theme.dim('… ')}${shownContent[0]}`;
  }

  const labelWidth = Math.max(...visible.map(option => visibleLength(option.label)), 1);
  const hintWidth = Math.max(...visible.map(option => visibleLength(option.hint ?? '')), 0);
  const lines = [];
  lines.push(`  ${theme.brand('◆ RMDL')} ${theme.muted('·')} ${theme.bold(title)}`);
  if (subtitle) lines.push(`    ${theme.muted(subtitle)}`);
  lines.push(`  ${theme.dim('─'.repeat(Math.min(46, columns - 4)))}`);

  const statusLabel = '  目录  ';
  const available = Math.max(8, columns - statusLabel.length - 2);
  const statusText = status ?? process.cwd();
  const shown = statusText.length > available ? `…${statusText.slice(-(available - 1))}` : statusText;

  let buffer = '';
  const writeRow = (row, text) => {
    if (row < 1 || row > rows) return;
    buffer += `\x1b[${row};1H${CLEAR_LINE}${clipVisible(text, columns)}`;
  };
  lines.forEach((line, at) => writeRow(at + 1, line));
  for (let row = 0; row < contentHeight; row++) writeRow(contentTop + row, shownContent[row] ?? '');
  if (separatorRow >= contentTop) writeRow(separatorRow, `  ${theme.dim('─'.repeat(Math.min(46, columns - 4)))}`);
  visible.forEach((option, at) => {
    const absolute = start + at;
    const number = String(absolute + 1);
    const label = pad(option.label, labelWidth);
    const hint = option.hint ? `  ${pad(option.hint, hintWidth)}` : '';
    const text = absolute === index
      ? theme.accent(`  ${number}  ${label}${hint}`)
      : `  ${theme.muted(number)}  ${label}${theme.muted(hint)}`;
    writeRow(optionsTop + at, text);
  });
  if (overflow) {
    writeRow(optionsTop + visible.length, `    ${theme.muted(`… ${start + 1}-${start + visible.length} / ${options.length}`)}`);
  }
  writeRow(rows - 1, `  ${theme.muted(footer ?? '↑/↓ 选择 · Enter 确认 · 数字键直达 · Esc 返回')}`);
  writeRow(rows, `${statusLabel}${theme.muted(shown)}`);
  output.write(buffer);
}

/**
 * 单行选择。返回选项的 value；Esc / q / Ctrl+C 返回 null。
 * 非 TTY 返回 null，由调用方回退到文本菜单。
 */
export async function select({
  title,
  subtitle = '',
  options,
  initial = 0,
  footer,
  fullscreen = false,
  status,
  content = [],
  input = process.stdin,
  output = process.stdout,
}) {
  if (!options?.length || !input.isTTY || !output.isTTY || process.env.RMDL_NO_TUI) return null;
  const useFullscreen = Boolean(fullscreen);
  const start = Math.min(Math.max(initial, 0), options.length - 1);
  let index = start;
  let rendered = 0;

  const draw = () => {
    if (useFullscreen) {
      drawFullscreen(output, { title, subtitle, options, index, footer, status, content });
      return;
    }
    const lines = frame({ title, subtitle, options, index, footer });
    if (rendered) output.write(`\x1b[${rendered}A`);
    for (const line of lines) output.write(`\r${CLEAR_LINE}${line}\n`);
    rendered = lines.length;
  };

  const clear = () => {
    if (rendered) {
      output.write(`\x1b[${rendered}A`);
      for (let line = 0; line < rendered; line++) output.write(`\r${CLEAR_LINE}\n`);
      output.write(`\x1b[${rendered}A\r`);
      rendered = 0;
    }
    if (useFullscreen) output.write('\x1b[H');
  };

  readline.emitKeypressEvents(input);
  input.setRawMode?.(true);
  input.resume?.();
  if (!useFullscreen) output.write(HIDE_CURSOR);

  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      input.removeListener('keypress', onKey);
      clear();
      if (!useFullscreen) {
        output.write(SHOW_CURSOR);
        if (value !== null && value !== undefined) {
          const chosen = options.find(option => option.value === value);
          if (chosen) output.write(`  ${theme.good('✓')} ${chosen.label}\n`);
        }
      }
      input.setRawMode?.(false);
      input.pause?.();
      resolve(value);
    };

    const onKey = (text, key = {}) => {
      if (key.ctrl && key.name === 'c') return finish(null);
      if (key.name === 'escape' || text === 'q') return finish(null);
      if (key.name === 'return' || key.name === 'enter') return finish(options[index].value);
      if (/^[1-9]$/.test(text ?? '')) {
        const at = Number(text) - 1;
        if (at < options.length) {
          index = at;
          draw();
          return finish(options[index].value);
        }
      }
      const moved = nextIndex(index, options.length, key.name);
      if (moved !== index) {
        index = moved;
        draw();
      }
    };

    input.on('keypress', onKey);
    draw();
  });
}

/** 文本输入，默认值用方括号提示；空输入返回默认值。 */
export async function ask(question, { defaultValue = '', input = process.stdin, output = process.stdout, fullscreen = false } = {}) {
  if (fullscreen && output.isTTY) {
    output.write(`\x1b[5;1H${CLEAR_LINE}`);
  }
  const rl = createInterface({ input, output, terminal: Boolean(output.isTTY) });
  try {
    const suffix = defaultValue ? theme.muted(` [${defaultValue}]`) : '';
    const answer = String(await rl.question(`  ${theme.accent('?')} ${question}${suffix} `) ?? '').trim();
    return answer || defaultValue;
  } finally {
    rl.close();
  }
}
