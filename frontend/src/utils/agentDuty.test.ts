import { describe, expect, it } from 'vitest';
import { agentDuty, DUTY_MAX_CHARS } from './agentDuty';

// The shape run 50 stored for "[E2E] 第五十轮助手" (compare/run50/hire-s1.png): a generated prompt that
// opens by addressing the colleague by name.
const RUN50_NAME = '[E2E] 第五十轮助手';
const RUN50_PROMPT = '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据，识别本周主线，归并同类事项。工作方式：以可回溯的事实为先，所有结论都能指回原始数据。';
// The shape run 50 stored for the fifteenth round (compare/run50/colleague-s1.png), no self-address.
const RUN50_PLAIN = '面向中文职场场景的每周销售数据整理助手，负责在用户已授权的数据源与数据范围内收集、清洗并汇总周度销售数据。核心产出为结构化周度汇总表和可审阅的中文周报草稿。';

describe('agentDuty', () => {
    it('takes the first sentence of the generated prompt and drops the self-address and the full stop', () => {
        expect(agentDuty({ name: RUN50_NAME, role_description: RUN50_PROMPT })).toBe('面向销售团队的每周销售数据整理数字员工');
    });

    it('is a presentation of real text: the result is always a piece of what is stored', () => {
        for (const role of [RUN50_PROMPT, RUN50_PLAIN]) {
            const duty = agentDuty({ name: RUN50_NAME, role_description: role });
            expect(duty.length).toBeGreaterThan(0);
            expect(role.replace(/\s+/g, ' ')).toContain(duty.replace(/…$/, ''));
        }
    });

    it('cuts a long first sentence to one line, at a clause break when there is one', () => {
        const duty = agentDuty({ name: RUN50_NAME, role_description: RUN50_PLAIN });
        expect(duty).toBe('面向中文职场场景的每周销售数据整理助手…');
        expect(Array.from(duty).length).toBeLessThanOrEqual(DUTY_MAX_CHARS);
        // No clause break to cut at: cut the characters.
        const bare = agentDuty({ role_description: `${'甲'.repeat(80)}。` });
        expect(bare).toBe(`${'甲'.repeat(DUTY_MAX_CHARS - 1)}…`);
    });

    it('prefers the short field when the colleague has one', () => {
        expect(agentDuty({ name: '周报助手', bio: '每周一整理销售数据，写好周报草稿给你看', role_description: RUN50_PROMPT }))
            .toBe('每周一整理销售数据，写好周报草稿给你看');
        // Only a real value counts; blank space falls back to the long text.
        expect(agentDuty({ name: RUN50_NAME, bio: '  \n ', role_description: RUN50_PROMPT })).toBe('面向销售团队的每周销售数据整理数字员工');
    });

    it('keeps a short field to one line', () => {
        expect(agentDuty({ bio: '整理周报\n第二行不显示' })).toBe('整理周报');
        expect(Array.from(agentDuty({ bio: '甲'.repeat(200) })).length).toBe(DUTY_MAX_CHARS);
    });

    it('returns an empty line for empty or missing text, and invents nothing', () => {
        expect(agentDuty({})).toBe('');
        expect(agentDuty({ name: 'x', role_description: '', bio: '' })).toBe('');
        expect(agentDuty({ name: 'x', role_description: '   \n  ', bio: null })).toBe('');
        expect(agentDuty({ name: 'x', role_description: undefined, bio: undefined })).toBe('');
        // Nothing but the self-address: there is no duty to show.
        expect(agentDuty({ name: 'x', role_description: '你是「x」。' })).toBe('');
    });

    it('removes a self-address with other quotes, by the stored name, and in English', () => {
        expect(agentDuty({ role_description: '你是“数据核对”，帮同事复核数字，找出对不上的地方。' })).toBe('帮同事复核数字，找出对不上的地方');
        expect(agentDuty({ name: '数据核对', role_description: '你是数据核对，帮同事复核数字。' })).toBe('帮同事复核数字');
        expect(agentDuty({ name: 'Data Checker', role_description: 'You are "Data Checker", a colleague who re-checks figures. It flags mismatches.' })).toBe('a colleague who re-checks figures');
    });

    it('leaves a sentence that merely starts with 你是 alone', () => {
        expect(agentDuty({ name: '周报助手', role_description: '你是一名资深数据分析师，负责周报。' })).toBe('你是一名资深数据分析师，负责周报');
    });

    it('uses the first line of a multi-line prompt and ignores later ones', () => {
        expect(agentDuty({ role_description: '每天看竞品和行业动态，有变化告诉你\n\n边界：不对外发送。' })).toBe('每天看竞品和行业动态，有变化告诉你');
    });

    it('reads English text by sentence', () => {
        expect(agentDuty({ role_description: 'DevOps engineer for CI/CD pipelines. Handles deploys v2.5 and incidents.' })).toBe('DevOps engineer for CI/CD pipelines');
    });

    it('copes with the list endpoint, which cuts the stored text at 320 characters and ends it with three dots', () => {
        const cut = '面向中文职场场景的每周销售数据整理助手，负责在用户已授权的数据源...';
        expect(agentDuty({ role_description: cut })).toBe('面向中文职场场景的每周销售数据整理助手，负责在用户已授权的数据源…');
        // Cut after the first sentence is complete: the first sentence is shown whole.
        expect(agentDuty({ name: RUN50_NAME, role_description: `${RUN50_PROMPT.slice(0, 60)}...` })).toBe('面向销售团队的每周销售数据整理数字员工');
    });
});
