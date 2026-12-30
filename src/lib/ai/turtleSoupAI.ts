import { callLLM } from './client';
import * as logic from './turtleLogic';

function withLocalAI<T extends { invoke: typeof callLLM }, R>(action: (params: T) => Promise<R>) {
  return (params: Omit<T, 'invoke'>) => action({ ...params, invoke: callLLM } as T);
}

// 仅供演示模式、出题者和人工主持人使用。在线 AI 裁判由 Worker 读取本局汤底。
export const generateTurtleSoupPuzzle = withLocalAI(logic.generateTurtleSoupPuzzle);
export const extractTurtleSoupKeyPoints = withLocalAI(logic.extractTurtleSoupKeyPoints);
export const judgeTurtleSoupQuestion = withLocalAI(logic.judgeTurtleSoupQuestion);
export const judgeTurtleSoupGuessBottom = withLocalAI(logic.judgeTurtleSoupGuessBottom);
export const generateTurtleSoupHint = withLocalAI(logic.generateTurtleSoupHint);
export const generateTurtleSoupRecap = withLocalAI(logic.generateTurtleSoupRecap);
export type { JudgeQuestionResult, JudgeGuessResult } from './turtleLogic';
