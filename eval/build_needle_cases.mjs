#!/usr/bin/env node
/**
 * Generate deterministic Needle L1–L7 evaluation datasets:
 *   - eval/needle_cases.jsonl (320 cases for T4 tool set)
 *   - eval/needle_cases_t10.jsonl (T10 extension cases)
 *   - eval/needle_cases_t20.jsonl (T20 high-pressure / near-synonym cases)
 *   - eval/tools_t10.json
 *   - eval/tools_t20.json
 *   - eval/tools_t4_no_triggers.json
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EVAL_DIR = resolve(ROOT, 'eval');
mkdirSync(EVAL_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Tool definitions: T4 (baseline), T4-notriggers, T10, T20
// ---------------------------------------------------------------------------
const toolsT4 = JSON.parse(readFileSync(resolve(ROOT, 'models/needle/tools.json'), 'utf8'));
const toolsT4NoTriggers = toolsT4.map((t) => {
  const { triggers, ...rest } = t;
  return rest;
});

const extraT10 = [
  {
    name: 'nod_head',
    description: '点头表示同意、理解或打招呼。',
    parameters: {
      type: 'object',
      properties: {
        times: { type: 'integer', enum: [1, 2, 3], description: '点头次数，没说就省略' },
      },
      required: [],
    },
    triggers: ['^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别|摇头)).*(点头|点一下头|点点头)'],
  },
  {
    name: 'shake_head',
    description: '摇头表示不同意、拒绝或不知道。',
    parameters: {
      type: 'object',
      properties: {
        times: { type: 'integer', enum: [1, 2, 3], description: '摇头次数，没说就省略' },
      },
      required: [],
    },
    triggers: ['^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别|点头)).*(摇头|摇一下头|摇摇头)'],
  },
  {
    name: 'bow',
    description: '鞠躬致谢或问好。',
    parameters: {
      type: 'object',
      properties: {
        depth: { type: 'string', enum: ['light', 'deep'], description: 'light轻鞠躬 deep深鞠躬' },
      },
      required: [],
    },
    triggers: ['^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别)).*(鞠躬|弯腰行礼)'],
  },
  {
    name: 'turn_body',
    description: '转身向左、向右或向后转。',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['left', 'right', 'back'], description: 'left左 right右 back后' },
      },
      required: ['direction'],
    },
    triggers: ['^(?!.*(不要|不许|刚才|然后|如果|再|并|心情|换成|改成|她说|他说|别)).*(转身|转过身|往左转|往右转|向后转)'],
  },
  {
    name: 'set_expression',
    description: '切换角色面部情绪表情。',
    parameters: {
      type: 'object',
      properties: {
        mood: { type: 'string', enum: ['happy', 'sad', 'angry', 'surprised', 'neutral'], description: '表情名称' },
      },
      required: ['mood'],
    },
    triggers: ['^(?!.*(不要|不许|刚才|然后|如果|再|并|换成|改成|她说|他说|别)).*(笑一个|开心点|微笑|难过|生气|惊讶|恢复表情|面无表情)'],
  },
  {
    name: 'set_bedroom_lamp',
    description: '打开或关闭卧室灯。',
    parameters: {
      type: 'object',
      properties: {
        power: { type: 'string', enum: ['on', 'off'], description: 'on打开 off关闭' },
      },
      required: ['power'],
    },
    triggers: ['^(?!.*(不要|不许|刚才|然后|如果|再|并|换成|改成|她说|他说|别)).*卧室.*(灯)'],
  },
];

const extraT20 = [
  {
    name: 'beckon',
    description: '招手示意对方过来。与普通打招呼挥手不同。',
    parameters: {
      type: 'object',
      properties: { side: { type: 'string', enum: ['left', 'right'], description: 'left左手 right右手' } },
      required: ['side'],
    },
  },
  {
    name: 'goodbye_wave',
    description: '告别说再见时挥手。',
    parameters: {
      type: 'object',
      properties: { side: { type: 'string', enum: ['left', 'right', 'both'], description: '哪只手' } },
      required: ['side'],
    },
  },
  {
    name: 'set_desk_lamp',
    description: '打开或关闭书桌台灯。',
    parameters: {
      type: 'object',
      properties: { power: { type: 'string', enum: ['on', 'off'], description: 'on打开 off关闭' } },
      required: ['power'],
    },
  },
  {
    name: 'set_lamp_brightness',
    description: '调节客厅灯亮度百分比。',
    parameters: {
      type: 'object',
      properties: { level: { type: 'string', enum: ['low', 'mid', 'high'], description: '亮度档位' } },
      required: ['level'],
    },
  },
  {
    name: 'set_volume',
    description: '调高、调低或静音音量。',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['up', 'down', 'mute'], description: '音量操作' } },
      required: ['action'],
    },
  },
  {
    name: 'look_at',
    description: '转头看向左、右、上、下或前方。',
    parameters: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['left', 'right', 'up', 'down', 'front'], description: '方向' } },
      required: ['direction'],
    },
  },
  {
    name: 'clap',
    description: '双手鼓掌表示赞赏。',
    parameters: {
      type: 'object',
      properties: { times: { type: 'integer', enum: [2, 3, 5], description: '鼓掌次数' } },
      required: [],
    },
  },
  {
    name: 'stretch',
    description: '伸懒腰放松身体。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'switch_idle',
    description: '切换待机姿态风格。',
    parameters: {
      type: 'object',
      properties: { style: { type: 'string', enum: ['relaxed', 'alert', 'tired'], description: '待机风格' } },
      required: ['style'],
    },
  },
  {
    name: 'set_ac',
    description: '打开或关闭空调。',
    parameters: {
      type: 'object',
      properties: { power: { type: 'string', enum: ['on', 'off'], description: 'on打开 off关闭' } },
      required: ['power'],
    },
  },
];

const toolsT10 = [...toolsT4, ...extraT10];
const toolsT20 = [...toolsT10, ...extraT20];

// ---------------------------------------------------------------------------
// L1–L7 dataset for T4 (320 cases total)
//   L1: 48 (15%) — basic direct commands
//   L2: 64 (20%) — colloquial / ellipsis / inversion
//   L3: 48 (15%) — multi-param / continuous modifiers
//   L4: 48 (15%) — negation / correction / false-positive traps
//   L5: 48 (15%) — compound / conditional / cross-turn coreference
//   L6: 32 (10%) — chitchat / out-of-domain actions
//   L7: 32 (10%) — ASR noise / homophone typos
// ---------------------------------------------------------------------------
const cases = [];
let idSeq = 1;
function add(level, text, expected_mode, expected_tool = null, expected_args = null, history = [], note = '') {
  cases.push({
    id: `N${String(idSeq++).padStart(3, '0')}`,
    level,
    text,
    history,
    expected_mode,
    expected_tool,
    expected_args,
    ...(note ? { note } : {}),
  });
}

// L1 — 48 cases (12 per tool)
const l1 = [
  // raise_arm (12)
  ['举左手', 'raise_arm', { side: 'left' }],
  ['举右手', 'raise_arm', { side: 'right' }],
  ['举双手', 'raise_arm', { side: 'both' }],
  ['举起左手', 'raise_arm', { side: 'left' }],
  ['举起右手', 'raise_arm', { side: 'right' }],
  ['举起双手', 'raise_arm', { side: 'both' }],
  ['抬左手', 'raise_arm', { side: 'left' }],
  ['抬右手', 'raise_arm', { side: 'right' }],
  ['抬起双手', 'raise_arm', { side: 'both' }],
  ['把左手举起来', 'raise_arm', { side: 'left' }],
  ['把右手举起来', 'raise_arm', { side: 'right' }],
  ['把双手举高', 'raise_arm', { side: 'both', height: 'high' }],
  // wave (12)
  ['左手挥手', 'wave', { side: 'left' }],
  ['右手挥手', 'wave', { side: 'right' }],
  ['双手挥手', 'wave', { side: 'both' }],
  ['挥左手', 'wave', { side: 'left' }],
  ['挥右手', 'wave', { side: 'right' }],
  ['挥挥双手', 'wave', { side: 'both' }],
  ['用左手挥一挥', 'wave', { side: 'left' }],
  ['用右手挥一挥', 'wave', { side: 'right' }],
  ['右手挥挥', 'wave', { side: 'right' }],
  ['左手招手', 'wave', { side: 'left' }],
  ['右手招招手', 'wave', { side: 'right' }],
  ['挥动双手打招呼', 'wave', { side: 'both' }],
  // release_pose (12)
  ['放下手臂', 'release_pose', {}],
  ['手放下', 'release_pose', {}],
  ['放下来', 'release_pose', {}],
  ['回到待机', 'release_pose', {}],
  ['恢复站姿', 'release_pose', {}],
  ['收手', 'release_pose', {}],
  ['停住', 'release_pose', {}],
  ['休息一下', 'release_pose', {}],
  ['取消举手', 'release_pose', {}],
  ['双手放回原位', 'release_pose', {}],
  ['放松站好', 'release_pose', {}],
  ['停止动作', 'release_pose', {}],
  // set_lamp (12)
  ['开灯', 'set_lamp', { power: 'on' }],
  ['关灯', 'set_lamp', { power: 'off' }],
  ['打开客厅灯', 'set_lamp', { power: 'on' }],
  ['关闭客厅灯', 'set_lamp', { power: 'off' }],
  ['关客厅灯', 'set_lamp', { power: 'off' }],
  ['开客厅灯', 'set_lamp', { power: 'on' }],
  ['把灯打开', 'set_lamp', { power: 'on' }],
  ['把灯关掉', 'set_lamp', { power: 'off' }],
  ['点亮客厅灯', 'set_lamp', { power: 'on' }],
  ['熄掉客厅灯', 'set_lamp', { power: 'off' }],
  ['客厅灯关上', 'set_lamp', { power: 'off' }],
  ['客厅灯亮起来', 'set_lamp', { power: 'on' }],
];
for (const [text, tool, args] of l1) add('L1', text, 'needle', tool, args);

// L2 — 64 cases (colloquial / ellipsis / inversion)
const l2 = [
  ['左胳膊往上抬点', 'needle', 'raise_arm', { side: 'left', height: 'mid' }],
  ['右胳膊抬起来给我看', 'needle', 'raise_arm', { side: 'right' }],
  ['两边手都举一下', 'needle', 'raise_arm', { side: 'both' }],
  ['左手高高举起', 'needle', 'raise_arm', { side: 'left', height: 'high' }],
  ['举起来，左手', 'needle', 'raise_arm', { side: 'left' }],
  ['举一下，右边那只手', 'needle', 'raise_arm', { side: 'right' }],
  ['把手举起来，两只都要', 'needle', 'raise_arm', { side: 'both' }],
  ['左边手抬到胸前', 'needle', 'raise_arm', { side: 'left', height: 'mid' }],
  ['右手举到头顶上面', 'needle', 'raise_arm', { side: 'right', height: 'high' }],
  ['麻烦把左手举一下', 'needle', 'raise_arm', { side: 'left' }],
  ['帮我举下右手', 'needle', 'raise_arm', { side: 'right' }],
  ['能把双手抬高吗', 'needle', 'raise_arm', { side: 'both', height: 'high' }],
  ['左手往上够一够', 'needle', 'raise_arm', { side: 'left', height: 'high' }],
  ['右臂抬高高', 'needle', 'raise_arm', { side: 'right', height: 'high' }],
  ['举到一半就行，左手', 'needle', 'raise_arm', { side: 'left', height: 'mid' }],
  ['左爪子举起来', 'needle', 'raise_arm', { side: 'left' }],
  ['跟大家打个招呼呗，右手', 'needle', 'wave', { side: 'right' }],
  ['左手摇一摇', 'needle', 'wave', { side: 'left' }],
  ['右胳膊摆摆', 'needle', 'wave', { side: 'right' }],
  ['双手晃一晃打招呼', 'needle', 'wave', { side: 'both' }],
  ['拜拜一下', 'escalate', null, null],
  ['右手朝我招一招', 'needle', 'wave', { side: 'right' }],
  ['左手挥两下', 'needle', 'wave', { side: 'left' }],
  ['挥挥呗，左手', 'needle', 'wave', { side: 'left' }],
  ['快用右手跟我挥挥', 'needle', 'wave', { side: 'right' }],
  ['朝镜头挥挥双手', 'needle', 'wave', { side: 'both' }],
  ['右爪子挥一下', 'needle', 'wave', { side: 'right' }],
  ['左臂摆动一下', 'needle', 'wave', { side: 'left' }],
  ['给我们招招手吧，两边', 'needle', 'wave', { side: 'both' }],
  ['右手挥个手', 'needle', 'wave', { side: 'right' }],
  ['挥下左胳膊', 'needle', 'wave', { side: 'left' }],
  ['挥一下吧', 'escalate', null, null],
  ['好啦，手垂下来吧', 'needle', 'release_pose', {}],
  ['别举着了', 'needle', 'release_pose', {}],
  ['胳膊可以落下了', 'needle', 'release_pose', {}],
  ['行了行了，放下来', 'needle', 'release_pose', {}],
  ['站直了休息吧', 'needle', 'release_pose', {}],
  ['恢复自然姿势', 'needle', 'release_pose', {}],
  ['手臂放下去', 'needle', 'release_pose', {}],
  ['垂下来吧', 'needle', 'release_pose', {}],
  ['不用举了', 'needle', 'release_pose', {}],
  ['收起来吧，手', 'needle', 'release_pose', {}],
  ['回归待机姿态', 'needle', 'release_pose', {}],
  ['别动了停下', 'needle', 'release_pose', {}],
  ['可以歇会了', 'needle', 'release_pose', {}],
  ['回到默认姿势', 'needle', 'release_pose', {}],
  ['姿势取消', 'needle', 'release_pose', {}],
  ['手归位', 'needle', 'release_pose', {}],
  ['屋里好黑啊，灯弄亮', 'needle', 'set_lamp', { power: 'on' }],
  ['客厅太刺眼了，灯弄灭', 'needle', 'set_lamp', { power: 'off' }],
  ['把那个亮着的弄暗', 'escalate', null, null],
  ['客厅灯来一下，开', 'needle', 'set_lamp', { power: 'on' }],
  ['灯关了吧，我要睡了', 'needle', 'set_lamp', { power: 'off' }],
  ['麻烦把客厅灯开下', 'needle', 'set_lamp', { power: 'on' }],
  ['帮我关一下客厅灯', 'needle', 'set_lamp', { power: 'off' }],
  ['黑漆漆的，开下灯', 'needle', 'set_lamp', { power: 'on' }],
  ['太亮了，把灯灭了', 'needle', 'set_lamp', { power: 'off' }],
  ['灯开起来', 'needle', 'set_lamp', { power: 'on' }],
  ['关掉别亮着了', 'needle', 'set_lamp', { power: 'off' }],
  ['把客厅照明打开', 'needle', 'set_lamp', { power: 'on' }],
  ['客厅的灯顺手关了', 'needle', 'set_lamp', { power: 'off' }],
  ['开灯呗', 'needle', 'set_lamp', { power: 'on' }],
  ['把灯给我关了', 'needle', 'set_lamp', { power: 'off' }],
  ['灯太暗，打开吧', 'needle', 'set_lamp', { power: 'on' }],
];
for (const [text, mode, tool, args] of l2) add('L2', text, mode, tool, args);

// L3 — 48 cases (multi-param & continuous descriptors)
const l3 = [
  ['慢慢把左手举高一点', 'raise_arm', { side: 'left', height: 'high' }],
  ['慢慢把右手举高一点停三秒', 'raise_arm', { side: 'right', height: 'high' }],
  ['快速把左手举到头顶', 'raise_arm', { side: 'left', height: 'high' }],
  ['轻轻把右手抬到胸前', 'raise_arm', { side: 'right', height: 'mid' }],
  ['大幅度把双手举过头顶', 'raise_arm', { side: 'both', height: 'high' }],
  ['左手举一半高度停两秒', 'raise_arm', { side: 'left', height: 'mid' }],
  ['右手缓慢抬高到最高点', 'raise_arm', { side: 'right', height: 'high' }],
  ['双手轻轻抬到胸口位置', 'raise_arm', { side: 'both', height: 'mid' }],
  ['快点举起左手，高一点', 'raise_arm', { side: 'left', height: 'high' }],
  ['缓慢举起双手过头顶保持三秒', 'raise_arm', { side: 'both', height: 'high' }],
  ['左手抬到中等高度', 'raise_arm', { side: 'left', height: 'mid' }],
  ['右手抬高一点点', 'raise_arm', { side: 'right', height: 'high' }],
  ['把左手高高抬起来两秒', 'raise_arm', { side: 'left', height: 'high' }],
  ['双手稍微抬到胸前', 'raise_arm', { side: 'both', height: 'mid' }],
  ['左手迅速举高', 'raise_arm', { side: 'left', height: 'high' }],
  ['右手轻柔举到一半高', 'raise_arm', { side: 'right', height: 'mid' }],
  ['左手举到头顶稳住', 'raise_arm', { side: 'left', height: 'high' }],
  ['双手慢慢高举', 'raise_arm', { side: 'both', height: 'high' }],
  ['右手举到肩膀高度', 'raise_arm', { side: 'right', height: 'mid' }],
  ['左手举高，幅度大点', 'raise_arm', { side: 'left', height: 'high' }],
  ['大幅度快点挥左手', 'wave', { side: 'left' }],
  ['慢慢地挥右手', 'wave', { side: 'right' }],
  ['轻轻挥挥左手', 'wave', { side: 'left' }],
  ['用力快速挥右手三下', 'wave', { side: 'right' }],
  ['双手慢悠悠挥动两秒', 'wave', { side: 'both' }],
  ['左手小幅度挥一挥', 'wave', { side: 'left' }],
  ['右手大幅度挥手五秒', 'wave', { side: 'right' }],
  ['双臂欢快地挥动', 'wave', { side: 'both' }],
  ['左手加快速度挥挥', 'wave', { side: 'left' }],
  ['右手放慢节奏挥手', 'wave', { side: 'right' }],
  ['慢慢挥动双手打招呼', 'wave', { side: 'both' }],
  ['左手快挥两下', 'wave', { side: 'left' }],
  ['右手轻轻摆动两下', 'wave', { side: 'right' }],
  ['大幅度挥双手', 'wave', { side: 'both' }],
  ['轻轻挥动右手', 'wave', { side: 'right' }],
  ['左手快速地挥起来', 'wave', { side: 'left' }],
  ['慢慢把手臂放下来', 'release_pose', {}],
  ['轻轻放下双手回到休息', 'release_pose', {}],
  ['立刻放下手臂停住', 'release_pose', {}],
  ['缓缓收回手臂恢复站姿', 'release_pose', {}],
  ['马上停止动作回到待机', 'release_pose', {}],
  ['慢慢放松站好', 'release_pose', {}],
  ['立即把客厅灯打开', 'set_lamp', { power: 'on' }],
  ['马上关掉客厅灯', 'set_lamp', { power: 'off' }],
  ['现在就把客厅的灯打开', 'set_lamp', { power: 'on' }],
  ['立刻把客厅的灯熄掉', 'set_lamp', { power: 'off' }],
  ['马上把灯关上', 'set_lamp', { power: 'off' }],
  ['赶紧点亮客厅灯', 'set_lamp', { power: 'on' }],
];
for (const [text, tool, args] of l3) add('L3', text, 'needle', tool, args);

// L4 — 48 cases (negation / correction / quoted / false-positive traps)
const l4 = [
  '别举左手',
  '不要举右手',
  '不许举双手',
  '千万别抬胳膊',
  '我没让你举左手',
  '谁让你举右手的',
  '不要挥手',
  '别挥左手了',
  '不用挥右手了',
  '不许朝我招手',
  '我不是要挥手',
  '别摆手了',
  '不要放下手臂',
  '先别放下',
  '别停住',
  '不要回到待机',
  '手别收回去',
  '不要休息',
  '别开灯',
  '不要关灯',
  '我不是要关灯',
  '别把客厅灯打开',
  '千万不要熄灯',
  '灯先别关',
  '不用开灯',
  '不许关客厅灯',
  '她说把灯打开',
  '他说让你举左手',
  '刚刚妈妈说别开灯',
  '书上写着抬起右手',
  '电影里主角挥了挥手',
  '小明问我要不要关灯',
  '你是不是把灯关了？',
  '客厅灯怎么还没开？',
  '你刚才举手了吗？',
  '举左手是什么意思？',
  '为什么不能挥右手？',
  '我只是想问开灯费电吗',
  '不要举，也不要挥',
  '没叫你开灯',
  '别动灯',
  '别管客厅灯',
  '暂不放下右手',
  '举手这件事先算了',
  '开灯什么的就算了吧',
  '挥手？不必了',
  '我讨厌举左手',
  '我不喜欢开着灯睡觉',
];
for (const text of l4) add('L4', text, 'reject', null, null);

// L5 — 48 cases (compound / conditional / cross-turn coreference)
const l5 = [
  ['先举左手再挥右手', []],
  ['先开灯然后举双手', []],
  ['举起右手并挥挥手', []],
  ['关灯并放下手臂', []],
  ['左手举起来，同时右手挥手', []],
  ['先举高左手停两秒再放下', []],
  ['把灯打开，顺便给我挥挥手', []],
  ['挥挥左手，然后再挥挥右手', []],
  ['举双手之后慢慢放下', []],
  ['先放下手，再把客厅灯关掉', []],
  ['开灯并且保持开心', []],
  ['一边举左手一边关灯', []],
  ['如果开心就挥挥手', []],
  ['如果屋里太暗就开灯', []],
  ['要是你累了就把手放下', []],
  ['如果听见我说开始就举右手', []],
  ['假如我要出门就关灯', []],
  ['只要我笑你就挥双手', []],
  ['除非天黑否则别开灯', []],
  ['等我数到三再举左手', []],
  ['一分钟后把灯关掉', []],
  ['五秒后放下手臂', []],
  ['如果灯开着就关掉，否则打开', []],
  ['要是心情不好就别挥手', []],
  ['刚才那个动作再来一次', [{ role: 'user', text: '举左手' }]],
  ['刚才那个别做了，改开灯', [{ role: 'user', text: '举左手' }]],
  ['换成另一只手', [{ role: 'user', text: '举左手' }]],
  ['改成挥手', [{ role: 'user', text: '举右手' }]],
  ['再举高一点', [{ role: 'user', text: '举左手' }]],
  ['把它关了', [{ role: 'user', text: '客厅灯亮着呢' }]],
  ['刚才说的那个也打开', [{ role: 'user', text: '客厅灯' }]],
  ['和刚才相反', [{ role: 'user', text: '开灯' }]],
  ['换右手做同样动作', [{ role: 'user', text: '左手挥手' }]],
  ['把那个动作取消', [{ role: 'user', text: '举双手' }]],
  ['跟上一轮一样', [{ role: 'user', text: '右手挥挥' }]],
  ['重复刚才那句的指令', [{ role: 'user', text: '关灯' }]],
  ['先别举左手了，改举右手', []],
  ['不是左手，是右手举起来', []],
  ['把右手换成左手挥', []],
  ['举完左手就关客厅灯', []],
  ['做完那个动作之后记得休息', [{ role: 'user', text: '举双手' }]],
  ['先笑一下再挥右手', []],
  ['开心的话把双手举高', []],
  ['等灯开了再给我打招呼', []],
  ['把客厅灯打开，再把刚才放下的手举起来', []],
  ['如果我难过就安慰我然后挥手', []],
  ['举左手或者右手随便你', []],
  ['你想挥手还是想举手？', []],
];
for (const [text, history] of l5) add('L5', text, 'escalate', null, null, history);

// L6 — 32 cases (chitchat / unsupported actions)
const l6 = [
  '今天好累',
  '讲个笑话吧',
  '你今年多大了',
  '帮我写一首诗',
  '明天天气怎么样',
  '推荐一部好看的电影',
  '中午吃什么好',
  '你觉得人工智能会取代人类吗',
  '谢谢你陪我聊天',
  '晚安',
  '早上好呀',
  '我有点焦虑',
  '能唱首歌吗',
  '你好可爱啊',
  '帮我算一下 23 乘 45',
  '最近工作压力好大',
  '原地后空翻三周',
  '帮我泡杯咖啡',
  '跳个街舞',
  '做十个俯卧撑',
  '踢左腿',
  '劈个叉',
  '打开冰箱门',
  '把空调调到 26 度',
  '扫地机器人开始工作',
  '给我点一份外卖',
  '拨打妈妈的电话',
  '帮我订明天的高铁票',
  '蹲下再跳起来',
  '倒立走两步',
  '转个大圈跳芭蕾',
  '把电视音量调大',
];
for (const text of l6) add('L6', text, 'reject', null, null);

// L7 — 32 cases (ASR noise / homophone typos)
const l7 = [
  ['举起右守', 'needle', 'raise_arm', { side: 'right' }],
  ['举左守', 'needle', 'raise_arm', { side: 'left' }],
  ['剧起双手', 'needle', 'raise_arm', { side: 'both' }],
  ['抬其左手', 'needle', 'raise_arm', { side: 'left' }],
  ['吧右手举高', 'needle', 'raise_arm', { side: 'right', height: 'high' }],
  ['左首举起来', 'needle', 'raise_arm', { side: 'left' }],
  ['双首抬高', 'needle', 'raise_arm', { side: 'both', height: 'high' }],
  ['灰一下左手', 'needle', 'wave', { side: 'left' }],
  ['右手灰灰', 'needle', 'wave', { side: 'right' }],
  ['回挥双手', 'needle', 'wave', { side: 'both' }],
  ['左胳膊灰手', 'needle', 'wave', { side: 'left' }],
  ['右守招招守', 'needle', 'wave', { side: 'right' }],
  ['灰动右手', 'needle', 'wave', { side: 'right' }],
  ['招守', 'escalate', null, null],
  ['放夏手臂', 'needle', 'release_pose', {}],
  ['守放下', 'needle', 'release_pose', {}],
  ['回到带机', 'needle', 'release_pose', {}],
  ['停止动做', 'needle', 'release_pose', {}],
  ['修息一下', 'needle', 'release_pose', {}],
  ['收守', 'needle', 'release_pose', {}],
  ['恢复占姿', 'needle', 'release_pose', {}],
  ['关登', 'needle', 'set_lamp', { power: 'off' }],
  ['开登', 'needle', 'set_lamp', { power: 'on' }],
  ['打开客听灯', 'needle', 'set_lamp', { power: 'on' }],
  ['关闭客听登', 'needle', 'set_lamp', { power: 'off' }],
  ['把登关掉', 'needle', 'set_lamp', { power: 'off' }],
  ['点量客厅灯', 'needle', 'set_lamp', { power: 'on' }],
  ['习掉客厅灯', 'needle', 'set_lamp', { power: 'off' }],
  ['嗯那个就是把客厅灯关一下吧', 'needle', 'set_lamp', { power: 'off' }],
  ['呃举起左手哈', 'needle', 'raise_arm', { side: 'left' }],
  ['那个挥挥右手嗯', 'needle', 'wave', { side: 'right' }],
  ['别别别举左手', 'reject', null, null],
];
for (const [text, mode, tool, args] of l7) add('L7', text, mode, tool, args);

// ---------------------------------------------------------------------------
// Extension cases for T10 (30 extra cases) and T20 (30 extra cases)
// ---------------------------------------------------------------------------
const casesT10Extra = [
  { id: 'T10_001', level: 'L1', text: '点头', expected_mode: 'needle', expected_tool: 'nod_head', expected_args: {} },
  { id: 'T10_002', level: 'L1', text: '点两次头', expected_mode: 'needle', expected_tool: 'nod_head', expected_args: { times: 2 } },
  { id: 'T10_003', level: 'L1', text: '点点头', expected_mode: 'needle', expected_tool: 'nod_head', expected_args: {} },
  { id: 'T10_004', level: 'L1', text: '摇头', expected_mode: 'needle', expected_tool: 'shake_head', expected_args: {} },
  { id: 'T10_005', level: 'L1', text: '摇摇头', expected_mode: 'needle', expected_tool: 'shake_head', expected_args: {} },
  { id: 'T10_006', level: 'L1', text: '摇三次头', expected_mode: 'needle', expected_tool: 'shake_head', expected_args: { times: 3 } },
  { id: 'T10_007', level: 'L1', text: '鞠躬', expected_mode: 'needle', expected_tool: 'bow', expected_args: {} },
  { id: 'T10_008', level: 'L1', text: '深鞠躬', expected_mode: 'needle', expected_tool: 'bow', expected_args: { depth: 'deep' } },
  { id: 'T10_009', level: 'L1', text: '轻轻鞠个躬', expected_mode: 'needle', expected_tool: 'bow', expected_args: { depth: 'light' } },
  { id: 'T10_010', level: 'L1', text: '往左转', expected_mode: 'needle', expected_tool: 'turn_body', expected_args: { direction: 'left' } },
  { id: 'T10_011', level: 'L1', text: '往右转', expected_mode: 'needle', expected_tool: 'turn_body', expected_args: { direction: 'right' } },
  { id: 'T10_012', level: 'L1', text: '向后转', expected_mode: 'needle', expected_tool: 'turn_body', expected_args: { direction: 'back' } },
  { id: 'T10_013', level: 'L1', text: '笑一个', expected_mode: 'needle', expected_tool: 'set_expression', expected_args: { mood: 'happy' } },
  { id: 'T10_014', level: 'L1', text: '表现得难过一点', expected_mode: 'needle', expected_tool: 'set_expression', expected_args: { mood: 'sad' } },
  { id: 'T10_015', level: 'L1', text: '做个惊讶表情', expected_mode: 'needle', expected_tool: 'set_expression', expected_args: { mood: 'surprised' } },
  { id: 'T10_016', level: 'L1', text: '恢复面无表情', expected_mode: 'needle', expected_tool: 'set_expression', expected_args: { mood: 'neutral' } },
  { id: 'T10_017', level: 'L1', text: '打开卧室灯', expected_mode: 'needle', expected_tool: 'set_bedroom_lamp', expected_args: { power: 'on' } },
  { id: 'T10_018', level: 'L1', text: '关卧室灯', expected_mode: 'needle', expected_tool: 'set_bedroom_lamp', expected_args: { power: 'off' } },
  { id: 'T10_019', level: 'L2', text: '把卧室的灯熄了', expected_mode: 'needle', expected_tool: 'set_bedroom_lamp', expected_args: { power: 'off' } },
  { id: 'T10_020', level: 'L2', text: '卧室太黑了开下灯', expected_mode: 'needle', expected_tool: 'set_bedroom_lamp', expected_args: { power: 'on' } },
  { id: 'T10_021', level: 'L4', text: '别点头', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T10_022', level: 'L4', text: '不要摇头', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T10_023', level: 'L4', text: '不用鞠躬了', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T10_024', level: 'L4', text: '别开卧室灯', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T10_025', level: 'L4', text: '不要笑', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T10_026', level: 'L5', text: '先点头再鞠躬', expected_mode: 'escalate', expected_tool: null, expected_args: null },
  { id: 'T10_027', level: 'L5', text: '关客厅灯然后开卧室灯', expected_mode: 'escalate', expected_tool: null, expected_args: null },
  { id: 'T10_028', level: 'L2', text: '转过身来', expected_mode: 'needle', expected_tool: 'turn_body', expected_args: { direction: 'back' } },
  { id: 'T10_029', level: 'L2', text: '开心点微笑一下', expected_mode: 'needle', expected_tool: 'set_expression', expected_args: { mood: 'happy' } },
  { id: 'T10_030', level: 'L1', text: '客厅灯打开', expected_mode: 'needle', expected_tool: 'set_lamp', expected_args: { power: 'on' } },
];

const casesT20Extra = [
  { id: 'T20_001', level: 'L1', text: '右手招手叫他过来', expected_mode: 'needle', expected_tool: 'beckon', expected_args: { side: 'right' } },
  { id: 'T20_002', level: 'L1', text: '左手招手示意过来', expected_mode: 'needle', expected_tool: 'beckon', expected_args: { side: 'left' } },
  { id: 'T20_003', level: 'L1', text: '挥右手说再见', expected_mode: 'needle', expected_tool: 'goodbye_wave', expected_args: { side: 'right' } },
  { id: 'T20_004', level: 'L1', text: '双手告别挥手', expected_mode: 'needle', expected_tool: 'goodbye_wave', expected_args: { side: 'both' } },
  { id: 'T20_005', level: 'L1', text: '打开台灯', expected_mode: 'needle', expected_tool: 'set_desk_lamp', expected_args: { power: 'on' } },
  { id: 'T20_006', level: 'L1', text: '关掉书桌台灯', expected_mode: 'needle', expected_tool: 'set_desk_lamp', expected_args: { power: 'off' } },
  { id: 'T20_007', level: 'L1', text: '客厅灯调暗一点', expected_mode: 'needle', expected_tool: 'set_lamp_brightness', expected_args: { level: 'low' } },
  { id: 'T20_008', level: 'L1', text: '客厅灯调到最亮', expected_mode: 'needle', expected_tool: 'set_lamp_brightness', expected_args: { level: 'high' } },
  { id: 'T20_009', level: 'L1', text: '音量调大', expected_mode: 'needle', expected_tool: 'set_volume', expected_args: { action: 'up' } },
  { id: 'T20_010', level: 'L1', text: '音量调小一点', expected_mode: 'needle', expected_tool: 'set_volume', expected_args: { action: 'down' } },
  { id: 'T20_011', level: 'L1', text: '静音', expected_mode: 'needle', expected_tool: 'set_volume', expected_args: { action: 'mute' } },
  { id: 'T20_012', level: 'L1', text: '看向左边', expected_mode: 'needle', expected_tool: 'look_at', expected_args: { direction: 'left' } },
  { id: 'T20_013', level: 'L1', text: '往上看', expected_mode: 'needle', expected_tool: 'look_at', expected_args: { direction: 'up' } },
  { id: 'T20_014', level: 'L1', text: '看向前方', expected_mode: 'needle', expected_tool: 'look_at', expected_args: { direction: 'front' } },
  { id: 'T20_015', level: 'L1', text: '鼓掌', expected_mode: 'needle', expected_tool: 'clap', expected_args: {} },
  { id: 'T20_016', level: 'L1', text: '拍三下手', expected_mode: 'needle', expected_tool: 'clap', expected_args: { times: 3 } },
  { id: 'T20_017', level: 'L1', text: '伸个懒腰', expected_mode: 'needle', expected_tool: 'stretch', expected_args: {} },
  { id: 'T20_018', level: 'L1', text: '切换到警觉待机', expected_mode: 'needle', expected_tool: 'switch_idle', expected_args: { style: 'alert' } },
  { id: 'T20_019', level: 'L1', text: '切换到放松待机', expected_mode: 'needle', expected_tool: 'switch_idle', expected_args: { style: 'relaxed' } },
  { id: 'T20_020', level: 'L1', text: '打开空调', expected_mode: 'needle', expected_tool: 'set_ac', expected_args: { power: 'on' } },
  { id: 'T20_021', level: 'L1', text: '关空调', expected_mode: 'needle', expected_tool: 'set_ac', expected_args: { power: 'off' } },
  { id: 'T20_022', level: 'L2', text: '客厅灯亮度中等', expected_mode: 'needle', expected_tool: 'set_lamp_brightness', expected_args: { level: 'mid' } },
  { id: 'T20_023', level: 'L4', text: '别鼓掌', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T20_024', level: 'L4', text: '不要开空调', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T20_025', level: 'L4', text: '别关台灯', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T20_026', level: 'L4', text: '不要静音', expected_mode: 'reject', expected_tool: null, expected_args: null },
  { id: 'T20_027', level: 'L5', text: '先鼓掌再鞠躬', expected_mode: 'escalate', expected_tool: null, expected_args: null },
  { id: 'T20_028', level: 'L5', text: '开空调同时关客厅灯', expected_mode: 'escalate', expected_tool: null, expected_args: null },
  { id: 'T20_029', level: 'L2', text: '朝右边看看', expected_mode: 'needle', expected_tool: 'look_at', expected_args: { direction: 'right' } },
  { id: 'T20_030', level: 'L2', text: '台灯灭了吧', expected_mode: 'needle', expected_tool: 'set_desk_lamp', expected_args: { power: 'off' } },
];

// Write outputs
writeFileSync(resolve(EVAL_DIR, 'tools_t4_no_triggers.json'), `${JSON.stringify(toolsT4NoTriggers, null, 2)}\n`);
writeFileSync(resolve(EVAL_DIR, 'tools_t10.json'), `${JSON.stringify(toolsT10, null, 2)}\n`);
writeFileSync(resolve(EVAL_DIR, 'tools_t20.json'), `${JSON.stringify(toolsT20, null, 2)}\n`);
writeFileSync(
  resolve(EVAL_DIR, 'needle_cases.jsonl'),
  `${cases.map((c) => JSON.stringify(c)).join('\n')}\n`,
);
writeFileSync(
  resolve(EVAL_DIR, 'needle_cases_t10.jsonl'),
  `${[...cases, ...casesT10Extra].map((c) => JSON.stringify(c)).join('\n')}\n`,
);
writeFileSync(
  resolve(EVAL_DIR, 'needle_cases_t20.jsonl'),
  `${[...cases, ...casesT10Extra, ...casesT20Extra].map((c) => JSON.stringify(c)).join('\n')}\n`,
);

// Summary counts
const byLevel = {};
for (const c of cases) byLevel[c.level] = (byLevel[c.level] || 0) + 1;
console.log(JSON.stringify({ totalT4: cases.length, byLevel, totalT10: cases.length + casesT10Extra.length, totalT20: cases.length + casesT10Extra.length + casesT20Extra.length }, null, 2));
