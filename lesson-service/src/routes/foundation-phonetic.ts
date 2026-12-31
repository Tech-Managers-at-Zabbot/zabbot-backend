// Spelling-based pedagogical cues, not acoustic alignment or IPA.
// Standard Yorùbá: grave = low (Do), unmarked/macron = mid (Re),
// acute = high (Mi). Tone-bearing units are vowels and syllabic nasals.
export type YorubaTone = "Do" | "Re" | "Mi";
export type ToneLetter = { text: string; tone: YorubaTone | null };
export type BitePronunciation = { words: ToneLetter[][]; guide: string | null };

const vowelSounds: Record<string, string> = {
  a: "ah", e: "ay", ẹ: "eh", i: "ee", o: "oh", ọ: "aw", u: "oo",
};
const vowels = new Set(Object.keys(vowelSounds));
const consonants = new Set(["b", "d", "f", "g", "h", "j", "k", "l", "m", "n", "p", "r", "s", "ṣ", "t", "w", "y"]);
const punctuation = /^[.,!?;:()"'’‘“”–—-]$/u;

function withoutTone(text: string) {
  return text.normalize("NFD").replace(/[\u0300\u0301\u0304]/g, "").normalize("NFC").toLowerCase();
}

function markedTone(text: string): YorubaTone | null {
  const nfd = text.normalize("NFD");
  if (nfd.includes("\u0300")) return "Do";
  if (nfd.includes("\u0301")) return "Mi";
  if (nfd.includes("\u0304")) return "Re";
  return null;
}

// Use the entered spelling, including underdots and combining diacritics.
// An unmarked n following a vowel is a nasal spelling marker when it is
// word-final or followed by a consonant; never give it a second tone.
function isSyllabicNasal(base: string, marked: YorubaTone | null, prev: string, next: string) {
  if (base !== "m" && base !== "n") return false;
  if (marked) return true;
  if (!prev && !next) return true;
  if (consonants.has(next)) {
    if (base === "m") return true;
    if (!prev || consonants.has(prev)) return true;
  }
  return false;
}

function cueForWord(letters: ToneLetter[]): string | null {
  const parts: string[] = [];
  let onset = "";
  let trailingPunctuation = "";
  for (let i = 0; i < letters.length; i++) {
    const base = withoutTone(letters[i].text);
    if (punctuation.test(base)) {
      // Do not approximate mid-word punctuation/elision; let the audio guide it.
      if (i < letters.length - 1 && !letters.slice(i).every(l => punctuation.test(l.text))) return null;
      trailingPunctuation += base;
      continue;
    }
    if (letters[i].tone && vowels.has(base)) {
      let sound = onset + vowelSounds[base];
      onset = "";
      const next = letters[i + 1];
      const following = letters[i + 2];
      if (next && withoutTone(next.text) === "n" && !next.tone &&
          (!following || !vowels.has(withoutTone(following.text)))) {
        sound += "(n)";
        i++;
      }
      parts.push(sound);
    } else if (letters[i].tone && (base === "m" || base === "n")) {
      if (onset) return null;
      parts.push(base + base);
    } else if (consonants.has(base)) {
      if (onset && !(onset === "g" && base === "b")) return null;
      onset += base === "ṣ" ? "sh" : base === "p" ? "kp" : base;
    } else {
      return null;
    }
  }
  if (onset || !parts.length) return null;
  return parts.join("-") + trailingPunctuation;
}

export function getBitePronunciation(phrase: unknown, storedTones: unknown): BitePronunciation | null {
  // Only apply to the existing normal Bite tone-list format, not other languages,
  // prose translations, grammar rules or unknown legacy data. "Me" is a known
  // legacy typo: we use the actual visible orthography, not the stale labels.
  if (typeof phrase !== "string" || !phrase.trim() ||
      typeof storedTones !== "string" || !/^(?:do|re|mi|me)(?:\s+(?:do|re|mi|me))*$/i.test(storedTones.trim())) return null;
  const words: ToneLetter[][] = [];
  for (const word of phrase.trim().normalize("NFC").split(/\s+/u)) {
    // Keep a combining tone mark and underdot attached to their base letter.
    const graphemes = word.match(/\P{M}\p{M}*/gu) ?? [];
    if (graphemes.join("") !== word) return null;
    const bases = graphemes.map(withoutTone);
    const letters: ToneLetter[] = [];
    for (let i = 0; i < graphemes.length; i++) {
      const text = graphemes[i];
      const base = bases[i];
      const marker = markedTone(text);
      // Reject conflicting/unrecognised marks; do not invent tone placement.
      const nfd = text.normalize("NFD");
      const toneMarks = nfd.match(/[\u0300\u0301\u0304]/g) ?? [];
      if (toneMarks.length > 1 || (!vowels.has(base) && !consonants.has(base) && !punctuation.test(base))) return null;
      const bearing = vowels.has(base) || isSyllabicNasal(base, marker, bases[i - 1] ?? "", bases[i + 1] ?? "");
      if (marker && !bearing) return null;
      letters.push({ text, tone: bearing ? marker ?? "Re" : null });
    }
    if (!letters.some(letter => letter.tone) && !letters.every(letter => punctuation.test(letter.text))) return null;
    words.push(letters);
  }
  if (!words.some(word => word.some(letter => letter.tone))) return null;
  const cues = words.map(cueForWord);
  return { words, guide: cues.every(cue => cue !== null) ? cues.join(" ") : null };
}


// Foundation words use a reviewed array of tones. Never invent a guide when
// spelling and tones disagree or the selected language is not Yorùbá.
export function deriveFoundationGuide(language: string, spelling: string, tones: string[]): string {
  if (language.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim() !== "yoruba") return "";
  const result = getBitePronunciation(spelling, tones.join(" "));
  const observed = result?.words.flatMap(word => word.flatMap(letter => letter.tone ? [letter.tone] : []));
  return result?.guide && JSON.stringify(observed) === JSON.stringify(tones) ? result.guide : "";
}
