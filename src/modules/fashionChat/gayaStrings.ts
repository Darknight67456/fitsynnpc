// Centralized bilingual (English + Bahasa Melayu) UI strings for Gaya & Trend Radar.

export type GayaLangPref = 'auto' | 'ms' | 'en'
export type GayaUiLang = 'en' | 'ms'

export const GAYA_LANG_STORAGE_KEY = 'gaya_lang'

export function readStoredGayaLang(): GayaLangPref {
  try {
    const v = localStorage.getItem(GAYA_LANG_STORAGE_KEY)
    if (v === 'ms' || v === 'en' || v === 'auto') return v
  } catch {
    // ignore storage restriction
  }
  return 'auto'
}

export function saveGayaLang(pref: GayaLangPref): void {
  try {
    localStorage.setItem(GAYA_LANG_STORAGE_KEY, pref)
  } catch {
    // ignore storage restriction
  }
}

export function resolveUiLang(pref: GayaLangPref, lastReplyLang: GayaUiLang = 'en'): GayaUiLang {
  if (pref === 'ms' || pref === 'en') return pref
  return lastReplyLang
}

export interface GayaStringBundle {
  subtitle: string
  launcherLabel: string
  launcherAria: string
  launcherBadgeTitle: string
  tabChat: string
  tabTrends: string
  clearChat: string
  geminiToggleWithPhoto: string
  geminiToggleTextOnly: string
  pdpaNotice: string
  greetingTitle: string
  greetingBody: string
  quickPromptsHeading: string
  quickPrompts: string[]
  inputPlaceholder: string
  send: string
  thinking: string
  disclaimer: string
  tryOn: string
  save: string
  saved: string
  askGaya: string
  wearIn3D: string
  swapsHeading: string
  picksHeading: string
  wardrobeSource: string
  catalogSource: string
  inYourWardrobe: string
  catalog: string
  illustration: string
  noMatchYet: string
  providerLocal: string
  providerGemini: string
  fallbackUnavailable: string
  fallbackTimeout: string
  fallbackRateLimited: string
  fallbackNoKey: string
  askGayaAboutThis: string
  criteriaLabels: {
    occasion: string
    color_harmony: string
    formality: string
    weather: string
  }
  criteriaStatus: {
    pass: string
    caution: string
    fail: string
  }
  sendingLabel: string
  trendTitle: string
  trendSubtitle: string
  trendLastUpdated: string
  trendStaleWarning: string
  trendWeeklyHeading: string
  trendEmpty: string
  trendLoading: string
  trendRefreshing: string
  trendTapHint: string
  trendScaleHint: string
  trendShowLow: (count: number) => string
  trendHideLow: string
  trendDefaultOccasion: string
  trendKeywordLabels: Record<string, string>
  trendLabels: {
    Rising: string
    Stable: string
    Cooling: string
    Low: string
  }
  trendPromptForKeyword: (keyword: string) => string
  trendItemPrompt: (itemName: string, keyword: string, occasion?: string) => string
}

export const GAYA_STRINGS: Record<GayaUiLang, GayaStringBundle> = {
  en: {
    subtitle: 'FitSync AI stylist',
    launcherLabel: 'Gaya',
    launcherAria: 'Open Gaya stylist chat',
    launcherBadgeTitle: 'Gaya has a review for your new capture',
    tabChat: 'Chat',
    tabTrends: 'Trend Radar',
    clearChat: 'Clear chat',
    geminiToggleWithPhoto: 'Use Gemini AI (with capture photo)',
    geminiToggleTextOnly: 'Use Gemini AI (text styling)',
    pdpaNotice:
      'Your outfit photo will be sent to Google Gemini for review. It is not stored by FitSync beyond your session.',
    greetingTitle: "Hi, I'm Gaya, your FitSync stylist.",
    greetingBody:
      "Show me an outfit and tell me where you're going, and I'll tell you if it works and what to swap.",
    quickPromptsHeading: 'Quick prompts',
    quickPrompts: [
      'Is my current outfit suitable for an office presentation?',
      'Critique my colours and tell me what to fix',
      'Recommend a smart-casual outfit for a rainy day',
      'What jacket or shoes from my wardrobe match this?',
    ],
    inputPlaceholder: 'Ask Gaya in English or Bahasa Melayu…',
    send: 'Send',
    thinking: 'Gaya is thinking…',
    disclaimer: 'Gaya gives style suggestions based on colour theory and your wardrobe. Final choice is always yours.',
    tryOn: 'Try On',
    save: 'Save',
    saved: 'Saved',
    askGaya: 'Ask Gaya',
    wearIn3D: 'Wear in 3D',
    swapsHeading: 'Suggested swaps & picks',
    picksHeading: 'Recommended pieces',
    wardrobeSource: 'Wardrobe',
    catalogSource: 'Catalog',
    inYourWardrobe: 'In your wardrobe',
    catalog: 'Catalog',
    illustration: 'Illustration',
    noMatchYet: 'No matching pieces yet.',
    providerLocal: 'Local AI',
    providerGemini: 'Gemini',
    fallbackUnavailable: 'Gemini unavailable — showing local AI review.',
    fallbackTimeout: 'Gemini timed out — showing local AI review.',
    fallbackRateLimited: 'Gemini rate limit reached — showing local AI review.',
    fallbackNoKey: 'Gemini key not configured — showing local AI review.',
    askGayaAboutThis: 'Ask Gaya about this',
    criteriaLabels: {
      occasion: 'Occasion',
      color_harmony: 'Colour harmony',
      formality: 'Formality',
      weather: 'Weather',
    },
    criteriaStatus: { pass: 'Good', caution: 'Check', fail: 'Not a fit' },
    sendingLabel: 'Sending your message',
    trendTitle: 'Malaysian Trend Radar',
    trendSubtitle: 'What people in Malaysia searched for on Google over the last 4 weeks.',
    trendLastUpdated: 'Last updated',
    trendStaleWarning: 'Trend data may be outdated.',
    trendWeeklyHeading: 'This week in short',
    trendEmpty: 'No trend data fetched yet.',
    trendLoading: 'Loading Malaysian fashion trends…',
    trendRefreshing: 'Fetching the latest Google Trends data…',
    trendTapHint: 'Tap a style to see pieces you can try on.',
    trendScaleHint: 'The most searched style scores 100. The % is the change from the 4 weeks before.',
    trendShowLow: (count: number) => `Show ${count} less-searched styles`,
    trendHideLow: 'Hide less-searched styles',
    trendDefaultOccasion: 'smart casual',
    trendKeywordLabels: {
      'baju kurung moden': 'Baju Kurung Moden',
      'baju melayu': 'Baju Melayu',
      kebaya: 'Kebaya',
      batik: 'Batik',
      'tudung bawal': 'Tudung Bawal',
      'jubah': 'Jubah',
      'baju raya': 'Baju Raya',
      'linen shirt': 'Linen Shirt',
      'smart casual': 'Smart Casual',
      'old money style': 'Old Money Style',
      'sage green outfit': 'Sage Green Outfit',
      'brown outfit': 'Brown Outfit',
      'navy outfit': 'Navy Outfit',
      'beige outfit': 'Beige Outfit',
      'black outfit': 'Black Outfit',
    },
    trendLabels: {
      Rising: 'Rising ▲',
      Stable: 'Stable ●',
      Cooling: 'Cooling ▼',
      Low: 'Low search volume',
    },
    trendPromptForKeyword: (kw: string) =>
      `Do I have anything in my wardrobe that fits the ${kw} trend?`,
    trendItemPrompt: (itemName: string, kw: string, occasion = 'smart casual') =>
      `Does ${itemName} fit the ${kw} trend for ${occasion}?`,
  },
  ms: {
    subtitle: 'Penata gaya AI FitSync',
    launcherLabel: 'Gaya',
    launcherAria: 'Buka sembang Gaya',
    launcherBadgeTitle: 'Gaya ada ulasan untuk rakaman baharu anda',
    tabChat: 'Sembang',
    tabTrends: 'Radar Trend',
    clearChat: 'Kosongkan sembang',
    geminiToggleWithPhoto: 'Guna Gemini AI (bersama foto rakaman)',
    geminiToggleTextOnly: 'Guna Gemini AI (gaya teks)',
    pdpaNotice:
      'Foto pakaian anda akan dihantar ke Google Gemini untuk semakan. Ia tidak disimpan oleh FitSync selepas sesi anda tamat.',
    greetingTitle: 'Hai, saya Gaya, penata gaya FitSync anda.',
    greetingBody:
      'Tunjukkan pakaian anda dan beritahu ke mana anda hendak pergi. Saya akan beritahu sama ada ia sesuai dan apa yang boleh ditukar.',
    quickPromptsHeading: 'Cadangan soalan',
    quickPrompts: [
      'Baju ni sesuai untuk temuduga?',
      'Kritik warna pakaian saya dan apa yang perlu dibaiki',
      'Cadangkan pakaian smart-casual untuk hari hujan',
      'Jaket atau kasut apa dalam almari saya yang padan?',
    ],
    inputPlaceholder: 'Tanya Gaya dalam Bahasa Melayu atau English…',
    send: 'Hantar',
    thinking: 'Gaya sedang berfikir…',
    disclaimer:
      'Gaya memberi cadangan gaya berdasarkan teori warna dan almari anda. Pilihan terakhir tetap di tangan anda.',
    tryOn: 'Cuba Pakai',
    save: 'Simpan',
    saved: 'Disimpan',
    askGaya: 'Tanya Gaya',
    wearIn3D: 'Pakai dalam 3D',
    swapsHeading: 'Cadangan tukaran & pilihan',
    picksHeading: 'Item dicadangkan',
    wardrobeSource: 'Almari',
    catalogSource: 'Katalog',
    inYourWardrobe: 'Dalam almari anda',
    catalog: 'Katalog',
    illustration: 'Ilustrasi',
    noMatchYet: 'Tiada item sepadan lagi.',
    providerLocal: 'AI Tempatan',
    providerGemini: 'Gemini',
    fallbackUnavailable: 'Gemini tidak tersedia — memaparkan semakan AI tempatan.',
    fallbackTimeout: 'Gemini tamat masa — memaparkan semakan AI tempatan.',
    fallbackRateLimited: 'Had panggilan Gemini dicapai — memaparkan semakan AI tempatan.',
    fallbackNoKey: 'Kunci Gemini belum ditetapkan — memaparkan semakan AI tempatan.',
    askGayaAboutThis: 'Tanya Gaya tentang ini',
    criteriaLabels: {
      occasion: 'Majlis',
      color_harmony: 'Keharmonian warna',
      formality: 'Tahap formal',
      weather: 'Cuaca',
    },
    criteriaStatus: { pass: 'Sesuai', caution: 'Semak', fail: 'Kurang sesuai' },
    sendingLabel: 'Menghantar mesej anda',
    trendTitle: 'Radar Trend Malaysia',
    trendSubtitle: 'Apa yang orang Malaysia cari di Google dalam 4 minggu lepas.',
    trendLastUpdated: 'Dikemas kini',
    trendStaleWarning: 'Data trend mungkin sudah lapuk.',
    trendWeeklyHeading: 'Ringkasan minggu ini',
    trendEmpty: 'Tiada data trend dimuat turun lagi.',
    trendLoading: 'Memuatkan trend fesyen Malaysia…',
    trendRefreshing: 'Sedang mengambil data Google Trends terkini…',
    trendTapHint: 'Ketik satu gaya untuk lihat pakaian yang boleh dicuba.',
    trendScaleHint: 'Gaya paling dicari mendapat skor 100. Peratus ialah perubahan berbanding 4 minggu sebelumnya.',
    trendShowLow: (count: number) => `Tunjuk ${count} gaya kurang dicari`,
    trendHideLow: 'Sembunyi gaya kurang dicari',
    trendDefaultOccasion: 'smart casual',
    trendKeywordLabels: {
      'baju kurung moden': 'Baju Kurung Moden',
      'baju melayu': 'Baju Melayu',
      kebaya: 'Kebaya',
      batik: 'Batik',
      'tudung bawal': 'Tudung Bawal',
      'jubah': 'Jubah',
      'baju raya': 'Baju Raya',
      'linen shirt': 'Kemeja Linen',
      'smart casual': 'Smart Casual',
      'old money style': 'Gaya Old Money',
      'sage green outfit': 'Gaya Hijau Sage',
      'brown outfit': 'Gaya Coklat',
      'navy outfit': 'Gaya Biru Tua',
      'beige outfit': 'Gaya Kuning Air',
      'black outfit': 'Gaya Hitam',
    },
    trendLabels: {
      Rising: 'Meningkat ▲',
      Stable: 'Stabil ●',
      Cooling: 'Menurun ▼',
      Low: 'Carian rendah',
    },
    trendPromptForKeyword: (kw: string) =>
      `Adakah saya mempunyai pakaian dalam almari yang sesuai dengan trend ${kw}?`,
    trendItemPrompt: (itemName: string, kw: string, occasion = 'smart casual') =>
      `Adakah ${itemName} sesuai dengan trend ${kw} untuk ${occasion}?`,
  },
}
