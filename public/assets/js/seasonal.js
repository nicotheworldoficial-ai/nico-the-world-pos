const BOGOTA_TIME_ZONE = 'America/Bogota';
// Persist this preference alongside the theme without requiring a schema change.
const PAUSED_THEME_SUFFIX = '|ntw-season=paused';
const PRESENTATION_THEME_MARKER = '|ntw-ui=';
const DEFAULT_PRESENTATION = {
  bannerUrl: '',
  bannerMediaType: 'image',
  sideUrl: '',
  sideMirror: true,
  bannerFixed: false,
  textMode: 'automatic',
  text: '',
  textColor: '#ffffff',
  textStyle: 'serif',
  textBold: false,
  textUnderline: false,
  overlayOpacity: 0
};

export function normalizeSeasonalMode(value) {
  return value === 'paused' ? 'paused' : 'automatic';
}
export function normalizeSeasonalPresentation(value) {
  const source = value && typeof value === 'object' ? value : {};
  const rawBannerUrl = String(source.bannerUrl || '').trim().slice(0, 1000);
  const normalizeMediaUrl = raw => {
    if (!raw) return '';
    try {
      const url = new URL(raw, typeof location === 'undefined' ? 'https://ntw.invalid/' : location.href);
      if (url.protocol === 'https:' || url.protocol === 'blob:'
        || (typeof location !== 'undefined' && url.origin === location.origin)) return url.href;
    } catch { return ''; }
    return '';
  };
  const bannerUrl = normalizeMediaUrl(rawBannerUrl);
  const inferredMediaType = /\.(mp4|webm)(?:[?#].*)?$/i.test(bannerUrl) ? 'video' : 'image';
  return {
    bannerUrl,
    bannerMediaType: source.bannerMediaType === 'video' || source.bannerMediaType === 'image'
      ? source.bannerMediaType
      : inferredMediaType,
    sideUrl: normalizeMediaUrl(String(source.sideUrl || '').trim().slice(0, 1000)),
    sideMirror: source.sideMirror !== false,
    bannerFixed: source.bannerFixed === true,
    textMode: ['none', 'custom', 'automatic'].includes(source.textMode)
      ? source.textMode
      : bannerUrl ? 'none' : 'automatic',
    text: String(source.text || '').replace(/[<>]/g, '').trim().slice(0, 80),
    textColor: /^#[0-9a-f]{6}$/i.test(String(source.textColor || '')) ? source.textColor : '#ffffff',
    textStyle: source.textStyle === 'sans' ? 'sans' : 'serif',
    textBold: source.textBold === true,
    textUnderline: source.textUnderline === true,
    overlayOpacity: Number.isFinite(Number(source.overlayOpacity))
      ? Math.min(70, Math.max(0, Number(source.overlayOpacity)))
      : 0
  };
}
export function parseStoreTheme(value) {
  const storedValue = String(value || 'oscuro').trim() || 'oscuro';
  let baseTheme = storedValue;
  let presentation = DEFAULT_PRESENTATION;
  const presentationIndex = baseTheme.indexOf(PRESENTATION_THEME_MARKER);
  if (presentationIndex >= 0) {
    const encoded = baseTheme.slice(presentationIndex + PRESENTATION_THEME_MARKER.length);
    baseTheme = baseTheme.slice(0, presentationIndex);
    try {
      presentation = normalizeSeasonalPresentation(JSON.parse(decodeURIComponent(encoded)));
    } catch {
      presentation = DEFAULT_PRESENTATION;
    }
  }
  const seasonalMode = baseTheme.endsWith(PAUSED_THEME_SUFFIX) ? 'paused' : 'automatic';
  if (seasonalMode === 'paused') baseTheme = baseTheme.slice(0, -PAUSED_THEME_SUFFIX.length);
  return {
    theme: baseTheme || 'oscuro',
    seasonalMode,
    seasonalPresentation: presentation
  };
}
export function serializeStoreTheme(theme, seasonalMode, seasonalPresentation = DEFAULT_PRESENTATION) {
  const baseTheme = parseStoreTheme(theme).theme;
  const normalizedPresentation = normalizeSeasonalPresentation(seasonalPresentation);
  const paused = normalizeSeasonalMode(seasonalMode) === 'paused' ? PAUSED_THEME_SUFFIX : '';
  const hasPresentation = normalizedPresentation.bannerUrl
    || normalizedPresentation.sideUrl
    || normalizedPresentation.bannerFixed
    || normalizedPresentation.sideMirror !== true
    || normalizedPresentation.textMode !== (normalizedPresentation.bannerUrl ? 'none' : 'automatic')
    || normalizedPresentation.text
    || normalizedPresentation.textColor !== '#ffffff'
    || normalizedPresentation.textStyle !== 'serif'
    || normalizedPresentation.textBold
    || normalizedPresentation.textUnderline
    || normalizedPresentation.overlayOpacity;
  const presentation = hasPresentation
    ? `${PRESENTATION_THEME_MARKER}${encodeURIComponent(JSON.stringify(normalizedPresentation))}`
    : '';
  return `${baseTheme}${paused}${presentation}`;
}

export function applySeasonalPresentation(presentation = DEFAULT_PRESENTATION) {
  const normalized = normalizeSeasonalPresentation(presentation);
  const body = document.body;
  if (!body) return;
  document.querySelectorAll('#seasonal-ribbon, #seasonal-preview').forEach(ribbon => {
    ribbon.classList.toggle('has-custom-banner', Boolean(normalized.bannerUrl));
    ribbon.classList.toggle('is-fixed', ribbon.id === 'seasonal-ribbon' && normalized.bannerFixed);
    ribbon.classList.toggle('has-seasonal-text', normalized.textMode !== 'none');
    ribbon.dataset.bannerMediaType = normalized.bannerMediaType;
    const text = ribbon.querySelector('.seasonal-ribbon-text');
    if (text) {
      text.hidden = normalized.textMode === 'none';
      if (normalized.textMode === 'custom') text.textContent = normalized.text;
      text.style.color = normalized.textColor;
      text.style.fontFamily = normalized.textStyle === 'sans' ? 'var(--font, sans-serif)' : "var(--season-title-font, 'DM Serif Display', serif)";
      text.style.fontWeight = normalized.textBold ? '700' : '400';
      text.style.textDecoration = normalized.textUnderline ? 'underline' : 'none';
    }
    ribbon.style.setProperty('--seasonal-overlay-opacity', String(normalized.overlayOpacity / 100));
    ribbon.style.setProperty('--seasonal-banner-image', normalized.bannerUrl
      ? `url(${JSON.stringify(normalized.bannerUrl)})`
      : 'none');
    let video = ribbon.querySelector(':scope > video[data-seasonal-banner-video]');
    if (normalized.bannerUrl && normalized.bannerMediaType === 'video') {
      if (!video) {
        video = document.createElement('video');
        video.dataset.seasonalBannerVideo = '';
        video.muted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        video.setAttribute('aria-hidden', 'true');
        ribbon.prepend(video);
      }
      if (video.src !== normalized.bannerUrl) video.src = normalized.bannerUrl;
      video.hidden = false;
      void video.play().catch(() => {});
    } else if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.hidden = true;
    }
  });
  body.classList.toggle('has-custom-side', Boolean(normalized.sideUrl));
  body.style.setProperty('--seasonal-side-image', normalized.sideUrl
    ? `url(${JSON.stringify(normalized.sideUrl)})`
    : 'none');
  body.dataset.sideMirror = String(normalized.sideMirror);
}

export function bogotaDateParts(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('La fecha de temporada no es válida.');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BOGOTA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
}

function dateKey(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function weekdayInMonth(year, month, weekday, occurrence) {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + (weekday - firstWeekday + 7) % 7 + (occurrence - 1) * 7;
}

function lastWeekdayInMonth(year, month, weekday) {
  const lastDay = new Date(Date.UTC(year, month, 0));
  return lastDay.getUTCDate() - (lastDay.getUTCDay() - weekday + 7) % 7;
}

function dayBefore(year, month, day, count) {
  return new Date(Date.UTC(year, month - 1, day - count)).toISOString().slice(0, 10);
}

export function isBlackFridayWindow(value = new Date()) {
  const { year, month, day } = bogotaDateParts(value);
  const currentDay = dateKey(year, month, day);
  const friday = dateKey(year, 11, lastWeekdayInMonth(year, 11, 5));
  const saturday = new Date(`${friday}T00:00:00Z`);
  saturday.setUTCDate(saturday.getUTCDate() + 1);
  return currentDay === friday || currentDay === saturday.toISOString().slice(0, 10);
}

export function getActivePromotions(promotions, value = new Date()) {
  const now = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(now)) throw new Error('La fecha de promociones no es válida.');
  return (Array.isArray(promotions) ? promotions : []).filter(promotion => {
    if (!promotion || promotion.active === false) return false;
    const startsAt = promotion.startsAt ? Date.parse(promotion.startsAt) : null;
    const endsAt = promotion.endsAt ? Date.parse(promotion.endsAt) : null;
    if ((startsAt !== null && !Number.isFinite(startsAt)) || (endsAt !== null && !Number.isFinite(endsAt))) return false;
    return (startsAt === null || startsAt <= now) && (endsAt === null || endsAt > now);
  });
}

function calendarSeason(value) {
  const { year, month, day } = bogotaDateParts(value);
  const currentDay = dateKey(year, month, day);
  if (month === 12) {
    const isYearEndClose = day >= 25;
    return {
      id: isYearEndClose ? 'year-end' : 'christmas',
      title: isYearEndClose ? `Feliz Fin de Año ${year}` : 'Navidad',
      label: isYearEndClose ? 'FELIZ FIN DE AÑO' : 'TEMPORADA NAVIDAD',
      ribbon: isYearEndClose ? 'FELIZ FIN DE AÑO · COLOMBIA' : 'TEMPORADA NAVIDAD · COLOMBIA',
      motif: isYearEndClose ? 'year-end' : 'christmas',
      motifLabel: isYearEndClose ? 'COTILLÓN DE FIN DE AÑO' : 'ÁRBOL DE NAVIDAD',
      isYearEndClose
    };
  }
  if (month === 1) {
    return {
      id: 'new-year',
      title: `Año Nuevo ${year}`,
      label: 'FELIZ AÑO NUEVO',
      ribbon: 'FELIZ AÑO NUEVO · COLOMBIA',
      motif: 'new-year',
      motifLabel: 'BRINDIS DE AÑO NUEVO',
      isYearEndClose: false
    };
  }
  if (month === 8) {
    return {
      id: 'kites',
      title: 'Día de las Cometas',
      label: 'TEMPORADA DE COMETAS',
      ribbon: 'TEMPORADA DE COMETAS · COLOMBIA',
      motif: 'kites',
      motifLabel: 'COMETA',
      isYearEndClose: false
    };
  }
  if (month === 10) {
    return {
      id: 'halloween',
      title: 'Halloween',
      label: 'TEMPORADA HALLOWEEN',
      ribbon: 'TEMPORADA HALLOWEEN · COLOMBIA',
      motif: 'halloween',
      motifLabel: 'CALABAZA DE HALLOWEEN',
      isYearEndClose: false
    };
  }
  const events = [
    {
      id: 'childrens-day',
      label: 'TEMPORADA DÍA DEL NIÑO',
      month: 4,
      day: lastWeekdayInMonth(year, 4, 6)
    },
    {
      id: 'mothers-day',
      label: 'TEMPORADA DÍA DE LA MADRE',
      month: 5,
      day: weekdayInMonth(year, 5, 0, 2)
    },
    {
      id: 'fathers-day',
      label: 'TEMPORADA DÍA DEL PADRE',
      month: 6,
      day: weekdayInMonth(year, 6, 0, 3)
    }
  ];
  const event = events.find(item => {
    const eventDay = dateKey(year, item.month, item.day);
    return currentDay >= dayBefore(year, item.month, item.day, 6) && currentDay <= eventDay;
  });
  return event ? {
    id: event.id,
    title: event.id === 'mothers-day'
      ? 'Día de la Madre'
      : event.id === 'fathers-day'
        ? 'Día del Padre'
        : 'Día del Niño',
    label: event.label,
    ribbon: `${event.label} · COLOMBIA`,
    motif: event.id,
    motifLabel: event.id === 'mothers-day'
      ? 'FLORES PARA MAMÁ'
      : event.id === 'fathers-day'
        ? 'CORBATA PARA PAPÁ'
        : 'DÍA DEL NIÑO',
    isYearEndClose: false
  } : null;
}

export function getSeasonalExperience(mode, promotions = [], value = new Date()) {
  const seasonalMode = normalizeSeasonalMode(mode);
  const activePromotions = getActivePromotions(promotions, value);
  if (seasonalMode === 'automatic' && isBlackFridayWindow(value) && activePromotions.length) {
    const { year, month, day } = bogotaDateParts(value);
    const currentDay = dateKey(year, month, day);
    const isFriday = currentDay === dateKey(year, 11, lastWeekdayInMonth(year, 11, 5));
    return {
      id: 'black-friday',
      title: isFriday ? 'Viernes Negro' : 'Día Negro',
      label: isFriday ? 'VIERNES NEGRO · OFERTAS ACTIVAS' : 'DÍA NEGRO · OFERTAS EXTENDIDAS',
      isBlackFriday: true,
      ribbon: '',
      motif: 'black-friday',
      motifLabel: 'VIERNES NEGRO',
      isYearEndClose: false,
      activePromotions
    };
  }
  const season = seasonalMode === 'automatic' ? calendarSeason(value) : null;
  return {
    id: season?.id || '',
    title: season?.title || '',
    label: season?.label || '',
    isBlackFriday: false,
    ribbon: season?.ribbon || '',
    motif: season?.motif || '',
    motifLabel: season?.motifLabel || '',
    isYearEndClose: season?.isYearEndClose === true,
    activePromotions
  };
}
