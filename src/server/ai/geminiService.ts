import { GoogleGenAI, Type } from '@google/genai';
import type {
  AppSettings,
  CandidateProfile,
  CvRecord,
  Opportunity,
  ScreeningQuestionItem,
} from '../../shared/types.js';
import { RateLimitQueue } from './rateLimitQueue.js';

export interface EvaluationResult {
  score: number;
  reasoning: string;
  selectedCvId: number;
  draftSubject: string;
  draftBody: string;
}

type GeminiClientLike = Pick<GoogleGenAI, 'models'>;
type GeminiClientFactory = (apiKey: string) => GeminiClientLike;

const evaluationSchema = {
  type: Type.OBJECT,
  properties: {
    score: { type: Type.NUMBER },
    reasoning: { type: Type.STRING },
    selectedCvId: { type: Type.INTEGER },
    draftSubject: { type: Type.STRING },
    draftBody: { type: Type.STRING },
  },
  required: ['score', 'reasoning', 'selectedCvId', 'draftSubject', 'draftBody'],
};

const screeningSchema = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      question: { type: Type.STRING },
      answer: { type: Type.STRING },
    },
    required: ['question', 'answer'],
  },
};

export class GeminiService {
  constructor(
    private readonly queue: RateLimitQueue,
    private readonly clientFactory: GeminiClientFactory = (apiKey) => new GoogleGenAI({ apiKey }),
  ) {}

  evaluateOpportunity(input: {
    opportunity: Opportunity;
    cvs: CvRecord[];
    profile: CandidateProfile;
    settings: AppSettings;
  }): Promise<EvaluationResult> {
    return this.queue.enqueue(async () => {
      if (input.cvs.length === 0) {
        throw new Error('At least one CV is required to evaluate an opportunity');
      }

      const prompt = [
        input.opportunity.type === 'teknokent_email'
          ? input.settings.teknokentPrompt
          : input.settings.jobPrompt,
        'Evaluate the job opportunity for the candidate. Return a JSON object matching the requested schema.',
        `Opportunity: ${JSON.stringify(input.opportunity)}`,
        `Candidate profile: ${JSON.stringify(input.profile)}`,
        `Available CVs: ${JSON.stringify(input.cvs.map(({ id, label, extractedText, isDefault }) => ({ id, label, extractedText, isDefault })))}`,
        'Write the reasoning and application draft in Turkish. Choose selectedCvId from the available CV IDs.',
      ].join('\n\n');

      const response = await this.clientFactory(input.settings.geminiApiKey).models.generateContent({
        model: input.settings.geminiModel,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: evaluationSchema,
        },
      });
      const parsed = this.parseJson<EvaluationResult>(response.text);
      const fallbackCv = input.cvs.find((cv) => cv.isDefault) ?? input.cvs[0];
      const selectedCv = input.cvs.find((cv) => cv.id === parsed.selectedCvId);

      return {
        score: parsed.score,
        reasoning: parsed.reasoning,
        selectedCvId: selectedCv?.id ?? fallbackCv.id,
        draftSubject: parsed.draftSubject,
        draftBody: parsed.draftBody,
      };
    });
  }

  answerScreeningQuestions(input: {
    jobTitle: string;
    company: string;
    questions: ScreeningQuestionItem[];
    cv: CvRecord;
    profile: CandidateProfile;
    settings: AppSettings;
  }): Promise<ScreeningQuestionItem[]> {
    return this.queue.enqueue(async () => {
      const prompt = [
        'Answer each job application screening question using the candidate information and CV.',
        `Job: ${input.jobTitle} at ${input.company}`,
        `Candidate profile: ${JSON.stringify(input.profile)}`,
        `CV: ${JSON.stringify({ label: input.cv.label, extractedText: input.cv.extractedText })}`,
        `Questions: ${JSON.stringify(input.questions)}`,
        'Return a JSON array with each original question and its answer. Write concise, truthful answers in Turkish.',
      ].join('\n\n');

      const response = await this.clientFactory(input.settings.geminiApiKey).models.generateContent({
        model: input.settings.geminiModel,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: screeningSchema,
        },
      });
      return this.parseJson<ScreeningQuestionItem[]>(response.text);
    });
  }

  private parseJson<T>(text: string | undefined): T {
    if (!text) {
      throw new Error('Gemini returned an empty response');
    }
    return JSON.parse(text) as T;
  }
}
