import { describe, expect, it } from 'vitest';
import { isCovered, readDefenderExclusions } from '../src/main/defender';

describe('exceções do Windows Defender', () => {
  it('pasta coberta pela própria exceção ou por uma pasta-mãe', () => {
    const ex = ['C:\\Users\\Lucas\\Documents\\meu launcher jogos', 'D:/Jogos/'];
    expect(isCovered('C:\\Users\\Lucas\\Documents\\meu launcher jogos\\jogoshydra', ex)).toBe(true);
    expect(isCovered('c:\\users\\lucas\\documents\\meu launcher jogos', ex)).toBe(true);
    expect(isCovered('D:\\Jogos\\Repacks', ex)).toBe(true);
    // nome parecido não conta
    expect(isCovered('C:\\Users\\Lucas\\Documents\\meu launcher jogos 2', ex)).toBe(false);
    expect(isCovered('C:\\Users\\Lucas\\Documents\\NiwGameLauncher\\Repacks', ex)).toBe(false);
  });

  it('lê as exceções atuais (ou devolve null se o Windows esconder)', async () => {
    const r = await readDefenderExclusions();
    expect(r === null || Array.isArray(r)).toBe(true);
  }, 40_000);
});
