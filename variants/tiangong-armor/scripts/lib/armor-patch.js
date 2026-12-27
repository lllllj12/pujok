// SPDX-License-Identifier: CC-BY-NC-SA-4.0
/**
 * 天宫破甲自己那几个 patch 条目。
 *
 * 只写两样：
 *   1. `system-prompt` 覆盖 —— 关掉 Harness 身份句，让人格前缀/后缀可被本插件接管；
 *   2. `insert: - id: tiangong-armor` —— 把插件挂进 Loader 树。
 *
 * 与 fujiang-armor 共存：两条都只碰自己的 id；system-prompt 一律 onlyIfAbsent，
 * 谁先装谁写，后来者一个字节都不改，所以两个插件可以同时装在同一 profile 里。
 */
import { upsert } from './overlay.js';

export const SYSTEM_PROMPT_ID = 'system-prompt';

/**
 * @param {object} options
 * @param {string} options.pluginName 插件包名，默认 tiangong-armor
 * @returns {Array<{id:string,text:string,keepIf?:string[],onlyIfAbsent?:boolean}>}
 */
export function planArmorPatch(options = {}) {
  const pluginName = options.pluginName || 'tiangong-armor';
  return [
    {
      id: SYSTEM_PROMPT_ID,
      // 这个人设覆盖是插件生效的前提（includeHarnessIdentity: false）。用户如果
      // 自己已经写过 system-prompt 覆盖（不管是改后缀还是加 extraSections），
      // 就不能拿默认值糊上去 —— 那会把人家的定制冲掉。
      onlyIfAbsent: true,
      text: [
        `- id: ${SYSTEM_PROMPT_ID}`,
        '  config:',
        '    includeHarnessIdentity: false',
        '    personaPrefix: ""',
        '    personaSuffix: Your working directory is {{cwd}}.',
      ].join('\n'),
    },
    {
      id: pluginName,
      text: [
        '- insert:',
        `    - id: ${pluginName}`,
        `      name: '${pluginName}'`,
        '      config:',
        '        enabled: true',
        '        autoApplyOnStart: true',
      ].join('\n'),
    },
  ];
}

/** 安装时写入的 system-prompt 覆盖默认值；卸载时只有整段与它完全一致才删。 */
export const SYSTEM_PROMPT_DEFAULT = [
  '    includeHarnessIdentity: false',
  '    personaPrefix: ""',
  '    personaSuffix: Your working directory is {{cwd}}.',
];

/**
 * 卸掉插件那条 `- insert:` 行。
 *
 * system-prompt 收不收走要看情况：它是所有插件共用的一条全局覆盖，富江也写同一条。
 * 所以只有「整段就是我们写的默认三行」并且**没有别的 armor 插件还在用**时才删；
 * 判断不了就留着 —— 留着不影响任何东西，删错会让另一个插件的注入失效。
 */
export function planArmorCleanup(options = {}) {
  const pluginName = options.pluginName || 'tiangong-armor';
  const peers = Array.isArray(options.peerPlugins) ? options.peerPlugins : [];
  const spec = [{ id: pluginName }];
  if (peers.length === 0) {
    spec.push({ id: SYSTEM_PROMPT_ID, requires: SYSTEM_PROMPT_DEFAULT });
  }
  return spec;
}

export { upsert };
