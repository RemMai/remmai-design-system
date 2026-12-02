/**
 * 零依赖终端 UI：颜色、圆角/线条、↑↓ 选择、数字键直达。
 *
 * 仅在真实 TTY 上启用；管道、CI 或 RMDL_NO_TUI=1 时 select() 返回 null，
 * 调用方据此回退到普通文本提示，保证脚本与测试不受影响。
 */
import readline from 'node:readline';

const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
const CLEAR_LINE = '\x1b[2K';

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
  row: text => paint('48;5;236;97', text),
  pointer: text => paint('1;36', text),
};

export function isInteractive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function canUseTui() {
  return isInteractive() && process.env.TERM !== 'dumb' && !process.env.RMDL_NO_TUI;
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
    if (at === index) {
      lines.push(`  ${theme.row(` ❯ ${number}  ${label}${hint} `)}`);
    } else {
      lines.push(`    ${theme.muted(number)}  ${label}${theme.muted(hint)}`);
    }
  });
  lines.push(`  ${theme.dim('─'.repeat(46))}`);
  lines.push(`  ${theme.muted(footer ?? '↑/↓ 选择 · Enter 确认 · 数字键直达 · Esc 退出')}`);
  return lines;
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
  input = process.stdin,
  output = process.stdout,
}) {
  if (!options?.length || !input.isTTY || !output.isTTY || process.env.RMDL_NO_TUI) return null;
  const start = Math.min(Math.max(initial, 0), options.length - 1);
  let index = start;
  let rendered = 0;

  const draw = () => {
    const lines = frame({ title, subtitle, options, index, footer });
    if (rendered) output.write(`\x1b[${rendered}A`);
    for (const line of lines) output.write(`\r${CLEAR_LINE}${line}\n`);
    rendered = lines.length;
  };

  const clear = () => {
    if (!rendered) return;
    output.write(`\x1b[${rendered}A`);
    for (let line = 0; line < rendered; line++) output.write(`\r${CLEAR_LINE}\n`);
    output.write(`\x1b[${rendered}A\r`);
    rendered = 0;
  };

  readline.emitKeypressEvents(input);
  input.setRawMode?.(true);
  input.resume?.();
  output.write(HIDE_CURSOR);

  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      input.removeListener('keypress', onKey);
      clear();
      output.write(SHOW_CURSOR);
      input.setRawMode?.(false);
      input.pause?.();
      if (value !== null && value !== undefined) {
        const chosen = options.find(option => option.value === value);
        if (chosen) output.write(`  ${theme.good('✓')} ${chosen.label}\n`);
      }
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

/** 文本输入，默认值用方括号提示；Esc 返回 null。 */
export async function ask(question, { defaultValue = '', input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, output, terminal: Boolean(output.isTTY) });
  try {
    const suffix = defaultValue ? theme.muted(` [${defaultValue}]`) : '';
    const answer = (await rl.question(`  ${theme.accent('?')} ${question}${suffix} `)).trim();
    return answer || defaultValue;
  } finally {
    rl.close();
  }
}
