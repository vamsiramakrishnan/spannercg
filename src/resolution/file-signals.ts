/**
 * Copyright 2026 Google LLC
 *
 * Use of this source code is governed by an MIT-style
 * license that can be found in the LICENSE file or at
 * https://opensource.org/licenses/MIT.
 */

/**
 * What the text of one file could contribute to edge synthesis.
 *
 * Synthesis asks the same questions of every file: does it emit an event, does
 * it render JSX, does it dispatch through a registry? The answers depend on the
 * path and the text alone, so extraction, which has the text at hand, records
 * them with the file. A pass then opens the files that matter to it, and a
 * sync does not read the whole repository again. A signal may be set in vain,
 * but where it is missing the pass must have nothing to find.
 */
import { stripCommentsForRegex } from './strip-comments';

/** Increase it whenever the signal of an unchanged file could change. */
export const SIGNALS_VERSION = 1;
const VERSION_UNIT = 2 ** 32;

export const SIGNAL = {
  emits: 1 << 0, listens: 1 << 1, jsx: 1 << 2, fieldChannel: 1 << 3, nativeEvent: 1 << 4, registry: 1 << 5,
  thunk: 1 << 6, rtkHook: 1 << 7, piniaFactory: 1 << 8, piniaUse: 1 << 9, vuex: 1 << 10, ginRoute: 1 << 11,
  celery: 1 << 12, spring: 1 << 13, mediatrHandler: 1 << 14, mediatrSend: 1 << 15, sidekiq: 1 << 16,
  erlangCallback: 1 << 17, erlangCall: 1 << 18, laravelListener: 1 << 19, laravelEvent: 1 << 20, pascalForm: 1 << 21,
} as const;

export const REGISTRAR_NAME = /^(on[A-Z]\w*|subscribe|addListener|addEventListener|register|watch|listen|addCallback)$/;
export const DISPATCHER_NAME = /(emit|trigger|notify|dispatch|fire|publish|flush)/i;
export const ON_RE = /\.(?:on|once|addListener)\(\s*['"]([^'"]+)['"]\s*,\s*(?:function\s+(\w+)|(?:this\.)?(\w+))/g;
export const EMIT_RE = /\.(?:emit|fire|dispatchEvent)\(\s*['"]([^'"]+)['"]/g;
export const JSX_TAG_RE = /<([A-Z][A-Za-z0-9_]*)[\s/>]/g;
export const RN_OBJC_SEND_RE = /\bsendEventWithName\s*:\s*@"([^"]+)"/g;
export const RN_SWIFT_SEND_RE = /\bsendEvent\s*\(\s*withName\s*:\s*"([^"]+)"/g;
export const RN_JVM_EMIT_RE = /\.emit\s*\(\s*"([^"]+)"\s*,/g;
export const RN_NATIVE_SENDEVENT_RE = /\bsendEvent\s*\([^;{}]*?"([^"]+)"/g;
export const THUNK_DECL_RE = /create(?:Async)?Thunk/;
const REGISTRY_ASSIGN_RE = /(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)|((?:this\.)?[A-Za-z_$][\w$]*))\s*=\s*\{/g;
// Begins at the bracket. To begin at the name would try every letter of the text.
const COMPUTED_ACCESS_RE = /\[\s*[A-Za-z_$][\w$.]*\s*\]\s*(?:\(|\.[A-Za-z_$])/g;
const REGISTRY_MIN_ENTRIES = 2;
export const REGISTRY_JS_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
export const RTK_HOOK_DERIVE_RE = /^use([A-Z][A-Za-z0-9]*?)(?:Query|Mutation)$/;
export const PINIA_CONSUMER_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue)$/;
export const PINIA_FACTORY_RE = /\b(?:export\s+)?const\s+(\w+)\s*=\s*defineStore\s*\(/g;
export const VUEX_DISPATCH_RE = /\b(?:dispatch|commit)\s*\(\s*['"]([A-Za-z][\w/]*)['"]/g;
export const CELERY_PY_EXT = /\.py$/;
export const SPRING_APP_LISTENER_RE = /\bApplicationListener\s*</;
export const SPRING_JAVA_EXT = /\.java$/;
export const MEDIATR_CS_EXT = /\.cs$/;
export const SIDEKIQ_RB_EXT = /\.rb$/;
export const ERLANG_EXT = /\.(?:erl|hrl)$/;
export const LARAVEL_PHP_EXT = /\.php$/;

export const commentsOf = (file: string) => /\.(?:jsx?|mjs|cjs)$/.test(file) ? 'javascript' : 'typescript';

/** Unlike `test`, leaves the position of a global pattern alone. */
const has = (content: string, re: RegExp): boolean => content.search(re) >= 0;

/** From the index of an opening `{`, return the brace-balanced body up to its matching `}`. */
function braceBody(src: string, openIdx: number): string | null {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(openIdx + 1, i);
  }
  return null;
}

/** Top-level `key: Identifier` entries of an object-literal body. DEPTH-AWARE: only depth-0
 *  segments are considered, so method-shorthand bodies (`number(a,b){…}`), arrow values
 *  (`x: () => …`), and nested objects (`x: { … }`) don't leak their inner `k: v` pairs as
 *  bogus handlers. The per-segment anchor (`^… key: Ident …$`) keeps only pure identifier
 *  values — a data value (`x: 5`), call, or arrow fails to match. */
function registryEntryNames(body: string): string[] {
  const segs: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { segs.push(body.slice(start, i)); start = i + 1; }
  }
  segs.push(body.slice(start));
  const names: string[] = [];
  for (const seg of segs) {
    const m = /^\s*(?:\[[^\]]+\]|['"]?[\w$]+['"]?)\s*:\s*([A-Za-z_$][\w$]*)\s*$/.exec(seg);
    if (m && m[1]!.length >= 3 && !names.includes(m[1]!)) names.push(m[1]!);
  }
  return names;
}

/** Normalizes a leading `this.` so a class FIELD-INITIALIZER registry (`commands = {…}`)
 *  matches a `this.commands[k]` dispatch, not just the constructor form `this.commands = {…}`. */
export const registryRef = (r: string): string => r.replace(/^this\./, '');

/** `(new )?(this.)?name[key]` before a call or a member, from left to right, none within another. */
export function computedAccesses(text: string): { ref: string; index: number }[] {
  const out: { ref: string; index: number }[] = [];
  let free = 0; // where the last one ended
  for (const m of text.matchAll(COMPUTED_ACCESS_RE)) {
    let end = m.index;
    while (end > free && /\s/.test(text[end - 1]!)) end--;
    let start = end;
    while (start > free && /[\w$]/.test(text[start - 1]!)) start--;
    const run = start;
    while (start < end && /\d/.test(text[start]!)) start++;
    if (start === end) continue;
    if (start === run && start - 5 >= free && text.startsWith('this.', start - 5)) start -= 5;
    let index = start;
    while (index > free && /\s/.test(text[index - 1]!)) index--;
    index = index < start && index - 3 >= free && /(?:^|\W)new$/.test(text.slice(Math.max(0, index - 4), index)) ? index - 3 : start;
    out.push({ ref: text.slice(start, end), index });
    free = m.index + m[0].length;
  }
  return out;
}

/** The object-literal registries of a file and the sites that dispatch through a computed key. */
export function scanObjectRegistry(file: string, content: string): {
  dispatches: Array<{ ref: string; line: number; chained: string | null }>;
  registries: Map<string, { names: string[]; line: number }>;
} | undefined {
  // Cheap pre-filter: a computed member access BY NAME (`ident[ident`) — the dispatch shape.
  if (!/[\w$]\s*\[\s*[A-Za-z_$]/.test(content)) return;
  // Skip minified/generated bundles (draco, three.min, base64…): their pervasive `h[x](...)`
  // calls + single-letter `{a:b}` literals are a false-positive minefield. Average line
  // length is the reliable tell — real source ~30–80, minified in the hundreds/thousands.
  const newlines = (content.match(/\n/g)?.length ?? 0) + 1;
  if (content.length / newlines > 200) return;
  const safe = stripCommentsForRegex(content, commentsOf(file));

  // 1. Dispatch sites: `(new )?<ref>[<ident-key>]` followed by a call or a chained method.
  //    A quoted-string key (`['save']`) does NOT match — that's a static access, not dispatch.
  const dispatches: Array<{ ref: string; line: number; chained: string | null }> = [];
  for (const { ref, index } of computedAccesses(safe)) {
    const win = safe.slice(index, index + 160);
    const cm = /\]\s*\([^)]*\)\s*\.\s*([A-Za-z_$][\w$]*)/.exec(win) || /\]\s*\.\s*([A-Za-z_$][\w$]*)/.exec(win);
    dispatches.push({ ref, line: safe.slice(0, index).split('\n').length, chained: cm ? cm[1]! : null });
  }
  if (!dispatches.length) return;
  const refs = new Set(dispatches.map((d) => registryRef(d.ref)));

  // 2. Registries: an object literal assigned to a dispatched ref, ≥2 entries resolving to callables.
  REGISTRY_ASSIGN_RE.lastIndex = 0;
  const registries = new Map<string, { names: string[]; line: number }>();
  let am: RegExpExecArray | null;
  while ((am = REGISTRY_ASSIGN_RE.exec(safe))) {
    const lhs = registryRef(am[1] ?? am[2]!);
    if (!refs.has(lhs) || registries.has(lhs)) continue;
    const body = braceBody(safe, am.index + am[0].length - 1);
    if (!body) continue;
    const names = registryEntryNames(body); // depth-0 `key: Identifier` entries only
    if (names.length >= REGISTRY_MIN_ENTRIES) {
      registries.set(lhs, { names, line: safe.slice(0, am.index).split('\n').length });
    }
  }
  return registries.size ? { dispatches, registries } : undefined;
}

/** Whether one function may fill a field of `this` that another one iterates. */
function hasFieldChannel(content: string): boolean {
  const filled = new Set([...content.matchAll(/this\.(\w+)\.(?:add|push|set)\(/g)].map(m => m[1]));
  return filled.size > 0 && has(content, DISPATCHER_NAME) &&
    [/\bof\s+(?:Array\.from\(\s*)?this\.(\w+)/g, /this\.(\w+)\.forEach\(/g]
      .some(re => [...content.matchAll(re)].some(m => filled.has(m[1])));
}

const sendsNativeEvent = (file: string, content: string): boolean =>
  /\.mm?$/.test(file) ? has(content, RN_OBJC_SEND_RE)
    : file.endsWith('.swift') ? has(content, RN_SWIFT_SEND_RE) || has(content, RN_NATIVE_SENDEVENT_RE)
    : /\.(?:java|kt)$/.test(file) && (has(content, RN_JVM_EMIT_RE) || has(content, RN_NATIVE_SENDEVENT_RE));

/** The {@link SIGNAL} bits of a file. */
export function fileSignals(file: string, content: string): number {
  let bits = /\.(dfm|fmx)$/i.test(file) ? SIGNAL.pascalForm : 0;
  const set = (bit: number, found: boolean) => { if (found) bits |= bit; };
  const text = (...parts: string[]) => parts.some(p => content.includes(p));

  set(SIGNAL.emits, text('.emit(', '.fire(', '.dispatchEvent(') && has(content, EMIT_RE));
  set(SIGNAL.listens, text('.on(', '.once(', '.addListener(') && has(content, /\.(?:on|once|addListener)\(\s*['"]/));
  set(SIGNAL.jsx, text('</', '/>') && has(content, JSX_TAG_RE));
  set(SIGNAL.fieldChannel, hasFieldChannel(content));
  set(SIGNAL.nativeEvent, sendsNativeEvent(file, content));
  set(SIGNAL.thunk, THUNK_DECL_RE.test(content));
  if (REGISTRY_JS_EXT.test(file)) set(SIGNAL.registry, !!scanObjectRegistry(file, content));
  set(SIGNAL.rtkHook, text('Query', 'Mutation') && /\buse[A-Z][A-Za-z0-9]*(?:Query|Mutation)\b/.test(content));
  if (PINIA_CONSUMER_EXT.test(file)) {
    set(SIGNAL.piniaFactory, text('defineStore') && has(content, PINIA_FACTORY_RE));
    set(SIGNAL.piniaUse, text('Store'));
    set(SIGNAL.vuex, text('dispatch(', 'commit(') && has(stripCommentsForRegex(content, commentsOf(file)), VUEX_DISPATCH_RE));
  } else if (file.endsWith('.go')) {
    set(SIGNAL.ginRoute, /\.(?:Use|GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|Any|Handle)\(/.test(content));
  } else if (CELERY_PY_EXT.test(file)) {
    set(SIGNAL.celery, text('.delay(', '.apply_async('));
  } else if (SPRING_JAVA_EXT.test(file)) {
    set(SIGNAL.spring, text('.publishEvent(', '@EventListener', '@TransactionalEventListener') || SPRING_APP_LISTENER_RE.test(content));
  } else if (MEDIATR_CS_EXT.test(file)) {
    set(SIGNAL.mediatrHandler, text('IRequestHandler<', 'INotificationHandler<'));
    set(SIGNAL.mediatrSend, text('.Send(', '.Publish('));
  } else if (SIDEKIQ_RB_EXT.test(file)) {
    set(SIGNAL.sidekiq, /\.perform_(?:async|in|at)\b/.test(content));
  } else if (ERLANG_EXT.test(file)) {
    set(SIGNAL.erlangCallback, text('-callback'));
    set(SIGNAL.erlangCall, /[A-Z][A-Za-z0-9_@]*:[a-z]/.test(content));
  } else if (LARAVEL_PHP_EXT.test(file)) {
    set(SIGNAL.laravelListener, text('function handle', '$listen'));
    set(SIGNAL.laravelEvent, text('event('));
  }
  return bits;
}

/** The form in which the index keeps them. */
export const recordSignals = (file: string, content: string): number =>
  SIGNALS_VERSION * VERSION_UNIT + fileSignals(file, content);

/** The bits of a record, or undefined if this version did not make it. */
export const readSignals = (record: number | null): number | undefined =>
  record !== null && Math.floor(record / VERSION_UNIT) === SIGNALS_VERSION ? record % VERSION_UNIT : undefined;
