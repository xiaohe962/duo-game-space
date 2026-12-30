export const EXCLUDED_GEMINI_MODEL_RE =
  /(embedding|embed|aqa|imagen|veo|lyria|tts|audio|whisper|speech|transcribe|omni|realtime|live|native-audio|robotics|computer-use|deep-research|learnlm|nano-banana|-image|image-gen|image-preview|tuning)/i;

export type GeminiThinkingMode = 'budget_zero' | 'level_minimal' | 'none';

export function getDefaultThinkingMode(modelId: string): GeminiThinkingMode {
  const lower = modelId.toLowerCase();
  if (lower.includes('thinking') || lower.includes('pro')) return 'none';
  // 实测：2.5-flash 与 3.1-flash-lite 用 thinkingBudget:0 更快（1.5s vs 5.0s）
  if (/^gemini-(?:2\.5-flash|3\.1-flash-lite)(?:$|[-_])/.test(lower)) {
    return 'budget_zero';
  }
  // 实测：3.5-flash-lite / flash-lite-latest / 3-flash-preview 需用 thinkingLevel:'minimal'（budget:0 会报 400 invalid argument）
  if (
    lower === 'gemini-flash-lite-latest' ||
    lower === 'gemini-flash-latest' ||
    /^gemini-3(?:\.\d+)?-flash(?:-lite)?(?:$|[-_])/.test(lower)
  ) {
    return 'level_minimal';
  }
  return 'none';
}

export function scoreGeminiModel(id: string): number {
  const lower = id.toLowerCase();
  let score = lower.startsWith('gemini-') ? 1000 : 0;
  // 实时双人互动优先选择极速低配额压力的 flash-lite / flash-8b 系列
  if (lower.includes('flash-lite') || lower.includes('flash-8b')) score += 340;
  else if (lower.includes('flash')) score += 290;
  else if (lower.includes('pro')) score += 180;
  else if (/(helium|argon|carbon|hydrogen|neon)/.test(lower)) score += 120;
  else score += 100;

  const ver = lower.match(/^gemini-(\d+(?:\.\d+)?)/);
  if (ver) score += parseFloat(ver[1]) * 10;
  else if (lower === 'gemini-flash-lite-latest') score += 30;
  else if (lower === 'gemini-flash-latest') score += 20;

  if (lower.includes('exp')) score += 10;
  else if (lower.includes('preview')) score += 25;
  else if (lower.includes('alpha') || lower.includes('beta')) score += 15;
  else score += 70;

  if (lower.includes('thinking')) score -= 50;
  if (/-\d{2}-\d{2}$/.test(lower) || /-\d{4}$/.test(lower)) score -= 5;
  return score;
}
