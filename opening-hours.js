(function (global) {
  "use strict";

  // Map OSM two-letter day codes to JS Date.getDay() indices (0 = Sunday .. 6 = Saturday).
  const DAY_INDEX = {
    su: 0,
    mo: 1,
    tu: 2,
    we: 3,
    th: 4,
    fr: 5,
    sa: 6,
  };

  function parseMinutes(hhmm) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const mins = Number(match[2]);
    if (hours < 0 || hours > 48 || mins < 0 || mins > 59) return null;
    return hours * 60 + mins;
  }

  function parseDaySpec(spec) {
    const days = new Set();
    const parts = spec.split(",");

    for (const rawPart of parts) {
      const part = rawPart.trim().toLowerCase();
      if (!part) return null;

      if (/^[a-z]{2}$/.test(part)) {
        if (!(part in DAY_INDEX)) return null;
        days.add(DAY_INDEX[part]);
        continue;
      }

      const rangeMatch = /^([a-z]{2})-([a-z]{2})$/.exec(part);
      if (!rangeMatch) return null;
      const startKey = rangeMatch[1];
      const endKey = rangeMatch[2];
      if (!(startKey in DAY_INDEX) || !(endKey in DAY_INDEX)) return null;

      let cur = DAY_INDEX[startKey];
      const end = DAY_INDEX[endKey];
      for (let guard = 0; guard < 7; guard += 1) {
        days.add(cur);
        if (cur === end) break;
        cur = (cur + 1) % 7;
      }
    }

    return days;
  }

  function parseTimeRanges(spec) {
    const cleaned = spec.trim().toLowerCase();
    if (cleaned === "off" || cleaned === "closed") {
      return { off: true, ranges: [] };
    }
    if (cleaned === "open" || cleaned === "24/7") {
      return { off: false, ranges: [{ start: 0, end: 1440 }] };
    }

    const ranges = [];
    for (const chunk of cleaned.split(",")) {
      const part = chunk.trim();
      const match = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(part);
      if (!match) return null;
      const start = parseMinutes(match[1]);
      let end = parseMinutes(match[2]);
      if (start === null || end === null) return null;
      if (end <= start) {
        // Overnight interval such as 18:00-02:00.
        end += 1440;
      }
      ranges.push({ start, end });
    }
    return { off: false, ranges };
  }

  function parseRule(rawRule) {
    const rule = rawRule.trim();
    if (!rule) return null;

    if (rule.toLowerCase() === "24/7") {
      return {
        days: new Set([0, 1, 2, 3, 4, 5, 6]),
        off: false,
        ranges: [{ start: 0, end: 1440 }],
      };
    }

    // Reject public-holiday, solar, month, or comment rules we cannot evaluate reliably.
    if (/\b(ph|sh|sunrise|sunset|dawn|dusk|easter|week|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(rule)) {
      return "unsupported";
    }

    // Strip optional trailing human comment like "09:00-18:00 \"by appointment\""?
    // Keep conservative: if quotes exist, mark unsupported because it often changes meaning.
    if (rule.includes('"')) {
      return "unsupported";
    }

    // Case 1: "<days> <times|off>"
    const dayTimeMatch = /^([a-z]{2}(?:-[a-z]{2})?(?:\s*,\s*[a-z]{2}(?:-[a-z]{2})?)*)\s+(.+)$/i.exec(rule);
    if (dayTimeMatch) {
      const days = parseDaySpec(dayTimeMatch[1]);
      const parsedTimes = parseTimeRanges(dayTimeMatch[2]);
      if (!days || !parsedTimes) return "unsupported";
      return { days, off: parsedTimes.off, ranges: parsedTimes.ranges };
    }

    // Case 2: "<times|off>" without explicit days (applies every day)
    const allDaysTimes = parseTimeRanges(rule);
    if (allDaysTimes) {
      return {
        days: new Set([0, 1, 2, 3, 4, 5, 6]),
        off: allDaysTimes.off,
        ranges: allDaysTimes.ranges,
      };
    }

    return "unsupported";
  }

  function evaluateRuleForDay(rules, dayOfWeek, minuteOfDay) {
    let matchedAny = false;
    let isOpen = false;

    for (const rule of rules) {
      if (!rule.days.has(dayOfWeek)) continue;
      matchedAny = true;
      if (rule.off) {
        isOpen = false;
      } else {
        isOpen = rule.ranges.some(
          (range) => minuteOfDay >= range.start && minuteOfDay < range.end
        );
      }
    }

    return { matchedAny, isOpen };
  }

  /**
   * Evaluates an OpenStreetMap `opening_hours` string at `date`.
   * Returns `{ status: 'open' | 'closed' | 'unknown', label: string }`.
   */
  function evaluateOpeningHours(rawValue, date = new Date()) {
    if (!rawValue || typeof rawValue !== "string") {
      return { status: "unknown", label: "Hours unknown" };
    }

    const trimmed = rawValue.trim();
    if (!trimmed) {
      return { status: "unknown", label: "Hours unknown" };
    }

    const rawRules = trimmed.split(";");
    const rules = [];
    for (const rawRule of rawRules) {
      if (!rawRule.trim()) continue;
      const parsed = parseRule(rawRule);
      if (parsed === "unsupported" || parsed === null) {
        return { status: "unknown", label: "Hours listed (check schedule)" };
      }
      rules.push(parsed);
    }

    if (rules.length === 0) {
      return { status: "unknown", label: "Hours unknown" };
    }

    const today = date.getDay();
    const yesterday = (today + 6) % 7;
    const nowMinutes = date.getHours() * 60 + date.getMinutes();

    // Check spillover from yesterday's overnight ranges (e.g. Fr 20:00-02:00 checked on Sa 01:00).
    const overnightCheck = evaluateRuleForDay(rules, yesterday, nowMinutes + 1440);
    if (overnightCheck.matchedAny && overnightCheck.isOpen) {
      return { status: "open", label: "Open now" };
    }

    const todayCheck = evaluateRuleForDay(rules, today, nowMinutes);
    if (todayCheck.matchedAny) {
      return todayCheck.isOpen
        ? { status: "open", label: "Open now" }
        : { status: "closed", label: "Closed now" };
    }

    // No rule matched today explicitly -> closed unless a fallback rule existed.
    return { status: "closed", label: "Closed today" };
  }

  function pad2(num) {
    return String(num).padStart(2, "0");
  }

  function getNowPartsInTimeZone(ianaTimeZone, date) {
    if (ianaTimeZone && typeof Intl !== "undefined" && Intl.DateTimeFormat) {
      try {
        const formatter = new Intl.DateTimeFormat("en-US", {
          timeZone: ianaTimeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
        const parts = Object.fromEntries(
          formatter.formatToParts(date).map((part) => [part.type, part.value])
        );
        return {
          date: `${parts.year}-${parts.month}-${parts.day}`,
          key: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`,
        };
      } catch {
        // Fall back to local browser clock if the IANA timezone ID is invalid.
      }
    }

    const y = date.getFullYear();
    const m = pad2(date.getMonth() + 1);
    const d = pad2(date.getDate());
    const hh = pad2(date.getHours());
    const mm = pad2(date.getMinutes());
    return {
      date: `${y}-${m}-${d}`,
      key: `${y}-${m}-${d} ${hh}:${mm}`,
    };
  }

  /**
   * Evaluates a TomTom `openingHours` object (`mode: 'nextSevenDays'`).
   * Returns `{ status: 'open' | 'closed' | 'unknown', label: string, summary: string }`.
   */
  function evaluateTomTomOpeningHours(openingHours, ianaTimeZone, date = new Date()) {
    const ranges = openingHours && Array.isArray(openingHours.timeRanges)
      ? openingHours.timeRanges
      : null;

    if (!ranges || ranges.length === 0) {
      return { status: "unknown", label: "Hours unknown", summary: "" };
    }

    const now = getNowPartsInTimeZone(ianaTimeZone, date);
    let isOpen = false;
    const todaySlots = [];

    for (const range of ranges) {
      const s = range.startTime;
      const e = range.endTime;
      if (!s || !e || !s.date || !e.date) continue;

      const startHm = `${pad2(s.hour)}:${pad2(s.minute)}`;
      const endHm = `${pad2(e.hour)}:${pad2(e.minute)}`;
      const startKey = `${s.date} ${startHm}`;
      const endKey = `${e.date} ${endHm}`;

      if (now.key >= startKey && now.key < endKey) {
        isOpen = true;
      }

      if (s.date === now.date) {
        todaySlots.push(`${startHm}-${endHm}`);
      }
    }

    const summary = todaySlots.length > 0
      ? `Today: ${todaySlots.join(", ")}`
      : "Closed today";

    return isOpen
      ? { status: "open", label: "Open now", summary }
      : {
          status: "closed",
          label: todaySlots.length > 0 ? "Closed now" : "Closed today",
          summary,
        };
  }

  global.OpeningHoursParser = {
    evaluateOpeningHours,
    evaluateTomTomOpeningHours,
  };
})(window);
