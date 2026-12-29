'use strict';
const context = require('./proxy-context.cjs');

// A label is a hint from the subscription, not a geolocation result.
// Use an explicit vocabulary so typos cannot silently disable recovery.
const labels = {
  US: '美国|美國|United[ _-]*States|USA', JP: '日本|Japan|JPN',
  TW: '台湾|台灣|臺灣|Taiwan|TWN', SG: '新加坡|狮城|獅城|Singapore|SGP',
  KR: '韩国|韓國|南韩|南韓|Korea|KOR', GB: '英国|英國|United[ _-]*Kingdom|UK|GBR',
  CA: '加拿大|Canada', AU: '澳大利亚|澳大利亞|澳洲|Australia',
  DE: '德国|德國|Germany', FR: '法国|法國|France', NL: '荷兰|荷蘭|Netherlands',
  CH: '瑞士|Switzerland', SE: '瑞典|Sweden', FI: '芬兰|芬蘭|Finland',
  IT: '意大利|義大利|Italy', ES: '西班牙|Spain', BR: '巴西|Brazil',
  IN: '印度(?!尼西)|India', ID: '印度尼西亚|印度尼西亞|印尼|Indonesia',
  MY: '马来西亚|馬來西亞|Malaysia', TH: '泰国|泰國|Thailand', VN: '越南|Vietnam',
  PH: '菲律宾|菲律賓|Philippines', NZ: '新西兰|新西蘭|紐西蘭|New[ _-]*Zealand',
  TR: '土耳其|Turkey|Türkiye', RU: '俄罗斯|俄羅斯|Russia'
};
const patterns = Object.entries(labels).map(([code, names]) => {
  const flag = [...code].map(c => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65)).join('');
  const aliases = names.split('|');
  const local = aliases.filter(x => /^\p{Script=Han}/u.test(x));
  const latin = aliases.filter(x => !local.includes(x));
  return [code, new RegExp([flag, ...local, '(^|[^A-Za-z0-9])(?:' + [code, ...latin].join('|') + ')(?=[^A-Za-z]|$)'].join('|'), 'i')];
});
function isHongKong(name) {
  return /香港|🇭🇰|(^|[^A-Za-z])(?:HKG?|Hong[ _-]*Kong)([^A-Za-z]|$)/i.test(String(name).normalize('NFKC'));
}
function region(name) {
  const s = String(name).normalize('NFKC');
  if (isHongKong(s)) return null;
  const matches = patterns.filter(([, pattern]) => pattern.test(s));
  return matches.length === 1 ? matches[0][0] : null;
}
function normalize(values) {
  if (!Array.isArray(values) || values.some(x => typeof x !== 'string' || !/^[a-z]{2}$/i.test(x) ||
      !Object.hasOwn(labels, x.toUpperCase()))) {
    throw Error('不支持的恢复地区。香港始终排除。可用代码 ' + Object.keys(labels).join(' '));
  }
  return [...new Set(values.map(x => x.toUpperCase()))];
}
function policy(settings = context.readSettingsForEdit()) {
  return {regions: normalize(settings.recoveryRegions === undefined ? [] : settings.recoveryRegions),
    agyChecks: settings.agyChecks === true};
}
function describe(regions) {
  return '恢复候选地区：' + (regions.length ? regions.join(' / ') : '不限（排除香港）');
}
function command([action = 'list', ...args]) {
  if (action === 'list' && !args.length) return describe(policy().regions) + '\n可用代码：' + Object.keys(labels).join(' ');
  if ((action === 'set' && args.length) || (action === 'reset' && !args.length)) {
    const regions = normalize(args);
    return context.editSettings(settings => {
      if (regions.length) settings.recoveryRegions = regions;
      else delete settings.recoveryRegions;
      return describe(regions) + '。下次测速和恢复生效，当前节点不变。';
    });
  }
  throw Error('用法：proxy region list | set <地区代码> [...] | reset');
}
function agyCommand([action = 'status', ...extra]) {
  if (extra.length || !['on','off','status'].includes(action)) throw Error('用法：proxy auto agy on|off|status');
  if (action !== 'status') context.editSettings(settings => {
    if (action === 'on') settings.agyChecks = true;
    else delete settings.agyChecks;
  });
  return 'AGY 连通性和地区错误检测：' + (policy().agyChecks ? '已开启' : '已关闭');
}
module.exports = {isHongKong, region, policy, describe, command, agyCommand};
