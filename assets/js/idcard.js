/* ============================================================
 * 身份证号校验核心
 * 依据：GB 11643-1999《公民身份号码》/ ISO 7064 MOD 11-2
 * ============================================================ */
(function (global) {
  'use strict';

  var WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  var CHECK_CODES = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  var GENERIC_CITY = {
    '市辖区': 1,
    '县': 1,
    '省直辖县级行政区划': 1,
    '自治区直辖县级行政区划': 1
  };
  var MIN_YEAR = 1900;

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  /** 全角转半角、去空白并转大写 */
  function normalize(input) {
    var s = String(input == null ? '' : input);
    s = s.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).replace(/\u3000/g, ' ');
    return s.replace(/\s+/g, '').toUpperCase();
  }

  function calcCheckCode(first17) {
    var sum = 0;
    for (var i = 0; i < 17; i++) {
      sum += Number(first17.charAt(i)) * WEIGHTS[i];
    }
    return CHECK_CODES[sum % 11];
  }

  function isLeapYear(y) {
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  }

  function daysInMonth(y, m) {
    var days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (m === 2 && isLeapYear(y)) return 29;
    return days[m - 1] || 0;
  }

  /** 返回出生日期问题描述，合法时返回空字符串 */
  function birthIssue(y, m, d) {
    if (y < MIN_YEAR) return '出生年份 ' + y + ' 早于 ' + MIN_YEAR + ' 年';
    if (m < 1 || m > 12) return '出生月份 ' + pad2(m) + ' 不合法（应在 01–12 之间）';
    if (d < 1 || d > daysInMonth(y, m)) {
      return y + ' 年 ' + m + ' 月不存在 ' + d + ' 日';
    }
    var today = new Date();
    var date = new Date(y, m - 1, d);
    if (date.getTime() > new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) {
      return '出生日期晚于今天（' + y + '-' + pad2(m) + '-' + pad2(d) + '）';
    }
    return '';
  }

  function calcAge(y, m, d) {
    var today = new Date();
    var age = today.getFullYear() - y;
    var tm = today.getMonth() + 1;
    if (tm < m || (tm === m && today.getDate() < d)) age--;
    return age;
  }

  /**
   * 解析前 6 位行政区划码
   * 优先精确匹配区县；其次历史区划；再次市级；最后省级（兜底）
   */
  function resolveRegion(code) {
    var R = global.REGION_DATA || { p: {}, c: {}, a: {} };
    var H = global.REGION_HISTORY || {};
    var provinceCode = code.slice(0, 2);
    var cityCode = code.slice(0, 4);
    var provinceName = R.p[provinceCode];

    var areaEntry = R.a[code];
    var history = areaEntry ? null : H[code];

    if (!provinceName && !history) {
      return {
        valid: false, exact: false, historical: false, code: code,
        province: '', city: '', area: '', path: '',
        startYear: null, endYear: null, newCode: '', newName: ''
      };
    }

    var cityName = '';
    var areaName = '';
    var exact = false;
    var historical = false;
    var startYear = null;
    var endYear = null;
    var newCode = '';
    var newName = '';

    if (areaEntry) {
      var cityEntry = R.c[areaEntry[0]];
      cityName = cityEntry ? cityEntry[1] : '';
      areaName = areaEntry[1];
      exact = true;
    } else if (history) {
      historical = true;
      provinceName = history[0] || provinceName;
      cityName = history[1] || '';
      areaName = history[2] || '';
      startYear = history[3] || null;
      endYear = history[4] || null;
      newCode = history[5] || '';
      if (newCode && R.a[newCode]) newName = R.a[newCode][1];
    } else if (R.c[cityCode]) {
      cityName = R.c[cityCode][1];
    }

    if (!cityName || GENERIC_CITY[cityName]) cityName = '';

    var parts = [];
    if (provinceName && provinceName !== cityName) parts.push(provinceName);
    if (cityName) parts.push(cityName);
    if (areaName) parts.push(areaName);

    return {
      valid: true,
      exact: exact,
      historical: historical,
      code: code,
      province: provinceName,
      city: cityName,
      area: areaName,
      path: parts.join(' / '),
      startYear: startYear,
      endYear: endYear,
      newCode: newCode,
      newName: newName
    };
  }

  function uniqueChars(str) {
    var seen = {};
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (!seen[ch]) {
        seen[ch] = 1;
        out.push(ch);
      }
    }
    return out.join(' ');
  }

  function formatGrouped(id18) {
    if (!/^\d{17}[\dX]$/.test(id18)) return id18;
    return id18.slice(0, 6) + ' ' + id18.slice(6, 10) + ' ' +
      id18.slice(10, 14) + ' ' + id18.slice(14);
  }

  /**
   * 校验身份证号
   * @param {string} raw 原始输入
   * @param {object} options { includeRegion: boolean }
   */
  function validate(raw, options) {
    options = options || {};
    var includeRegion = options.includeRegion !== false;

    var input = String(raw == null ? '' : raw).trim();
    var id = normalize(input);
    var errors = [];
    var warnings = [];
    var checks = [];
    var info = {
      original: input,
      value: id,
      isLegacy15: false,
      birth: null,
      gender: '',
      age: null,
      check: null,
      region: null,
      sequence: ''
    };

    if (!id) {
      return {
        raw: input, value: id, valid: false,
        errors: ['身份证号不能为空'], warnings: [], checks: checks, info: info
      };
    }

    var lenOk = id.length === 18 || id.length === 15;
    checks.push({
      key: 'length',
      name: '长度校验',
      ok: lenOk,
      detail: lenOk
        ? (id.length === 15 ? '15 位（旧版号码）' : '18 位')
        : '当前 ' + id.length + ' 位（应为 18 位）'
    });
    if (!lenOk) {
      errors.push('长度错误：身份证号应为 18 位，当前为 ' + id.length + ' 位');
      return {
        raw: input, value: id, valid: false,
        errors: errors, warnings: warnings, checks: checks, info: info
      };
    }

    /* 15 位旧版号码：插入世纪位并补全校验码 */
    if (id.length === 15) {
      if (!/^\d{15}$/.test(id)) {
        errors.push('格式错误：15 位旧版身份证号应全部为数字');
        checks.push({ key: 'chars', name: '字符格式', ok: false, detail: '存在非数字字符' });
        return {
          raw: input, value: id, valid: false,
          errors: errors, warnings: warnings, checks: checks, info: info
        };
      }
      info.isLegacy15 = true;
      var first17 = id.slice(0, 6) + '19' + id.slice(6);
      id = first17 + calcCheckCode(first17);
      info.value = id;
      warnings.push('15 位旧版身份证号（1999 年前签发），已按规则升位为 18 位后校验');
    }

    /* 字符格式 */
    var charsOk = /^\d{17}[\dX]$/.test(id);
    var charDetail = '前 17 位数字 + 末位 ' + id.charAt(17);
    if (!charsOk) {
      var badChars = id.replace(/[\dX]/g, '');
      charDetail = badChars
        ? '存在非法字符：' + uniqueChars(badChars)
        : (/^\d{17}$/.test(id.slice(0, 17))
          ? '第 18 位必须为数字或 X'
          : '前 17 位必须为数字');
    }
    checks.push({ key: 'chars', name: '字符格式', ok: charsOk, detail: charDetail });
    if (!charsOk) errors.push('格式错误：' + charDetail);

    /* 出生日期 */
    var birth = null;
    var birthOk = false;
    var birthDetail = '';
    var y = Number(id.slice(6, 10));
    var m = Number(id.slice(10, 12));
    var d = Number(id.slice(12, 14));

    if (/^\d{8}$/.test(id.slice(6, 14))) {
      var issue = birthIssue(y, m, d);
      birth = { y: y, m: m, d: d, text: y + '-' + pad2(m) + '-' + pad2(d) };
      info.birth = birth;
      if (issue) {
        birthDetail = issue;
        errors.push('出生日期错误：' + issue);
      } else {
        birthOk = true;
        info.age = calcAge(y, m, d);
        birthDetail = birth.text + ' · ' + info.age + ' 周岁';
      }
    } else {
      birthDetail = '出生日期段不是 8 位数字';
      errors.push('出生日期错误：' + birthDetail);
    }
    checks.push({ key: 'birth', name: '出生日期', ok: birthOk, detail: birthDetail });

    /* 校验码 */
    var checkOk = false;
    var checkDetail = '';
    var actual = id.charAt(17);
    if (/^\d{17}$/.test(id.slice(0, 17)) && /^[\dX]$/.test(actual)) {
      var expected = calcCheckCode(id.slice(0, 17));
      checkOk = actual === expected;
      info.check = { actual: actual, expected: expected, valid: checkOk };
      if (checkOk) {
        checkDetail = 'ISO 7064 MOD 11-2 校验通过（' + actual + '）';
        if (info.isLegacy15) checkDetail = '升位后补全校验码 ' + expected;
      } else {
        checkDetail = '应为 ' + expected + '，实际为 ' + actual;
        errors.push('校验码错误：按 ISO 7064 计算应为「' + expected + '」，实际为「' + actual + '」');
      }
    } else {
      checkDetail = '校验码无法计算（前 17 位或末位格式错误）';
      errors.push('校验码错误：' + checkDetail);
    }
    checks.push({ key: 'check', name: '校验码', ok: checkOk, detail: checkDetail });

    /* 性别位 */
    var genderDigit = id.charAt(16);
    if (/^\d$/.test(genderDigit)) {
      info.gender = Number(genderDigit) % 2 === 1 ? '男' : '女';
      checks.push({
        key: 'gender', name: '性别位', ok: true,
        detail: '第 17 位为 ' + genderDigit + ' → ' + info.gender
      });
    }
    info.sequence = id.slice(14, 17);
    if (info.sequence === '000') {
      warnings.push('顺序码为 000，实际签发的身份证号码中不存在该顺序码');
    }

    /* 行政区划 */
    if (includeRegion && /^\d{6}$/.test(id.slice(0, 6))) {
      var region = resolveRegion(id.slice(0, 6));
      info.region = region;
      if (!region.valid) {
        var regionDetail = '区划码 ' + region.code + ' 不在全国行政区划代码库中';
        checks.push({ key: 'region', name: '行政区划码', ok: false, detail: regionDetail });
        errors.push('行政区划码无效：' + regionDetail);
      } else {
        var regionDetail = region.path + '（' + region.code + '）';
        if (region.historical) regionDetail += ' · 历史区划';
        checks.push({
          key: 'region', name: '行政区划码', ok: true,
          detail: regionDetail
        });
        if (region.historical) {
          var histName = region.area || region.city || region.province;
          var span = region.startYear
            ? '（' + region.startYear + (region.endYear ? '–' + region.endYear : ' 至今') + '，已撤销或更名）'
            : '（已撤销或更名）';
          var next = region.newCode
            ? '，现为' + (region.newName || '代码 ' + region.newCode) + '（' + region.newCode + '）'
            : '';
          warnings.push('行政区划码 ' + region.code + ' 为历史区划：原' + histName + span + next);
        } else if (!region.exact) {
          warnings.push('行政区划码 ' + region.code + ' 未精确匹配到区县，可能为历史区划，已按上级区划显示');
        }
      }
    }

    return {
      raw: input,
      value: id,
      valid: errors.length === 0,
      errors: errors,
      warnings: warnings,
      checks: checks,
      info: info
    };
  }

  global.IDCard = {
    validate: validate,
    normalize: normalize,
    formatGrouped: formatGrouped,
    resolveRegion: resolveRegion,
    calcCheckCode: calcCheckCode
  };
})(window);
