// Reads Vietnamese text aloud on the phone speaker with the system voice.
// A Vietnamese voice must exist on the phone (Android: Google TTS language
// data; iOS: Settings > Accessibility > Spoken Content > Vietnamese).

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

function vietnameseVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices()
  return voices.find((v) => v.lang.toLowerCase().startsWith('vi'))
}

export function hasVietnameseVoice(): boolean {
  return speechAvailable() && !!vietnameseVoice()
}

export function speakVietnamese(text: string, rate = 0.9): boolean {
  if (!speechAvailable() || !text.trim()) return false
  const synth = window.speechSynthesis
  synth.cancel()
  const u = new SpeechSynthesisUtterance(text)
  u.lang = 'vi-VN'
  u.rate = rate
  const voice = vietnameseVoice()
  if (voice) u.voice = voice
  synth.speak(u)
  return true
}

export function stopSpeaking(): void {
  if (speechAvailable()) window.speechSynthesis.cancel()
}
