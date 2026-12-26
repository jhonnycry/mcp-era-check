import { parseArguments, UsageError, type CheckCommand } from '../args.ts';

const FLAGS = ['strict', 'trace'] as const;
const VALUES = ['require', 'timeout', 'probe-timeout'] as const;
const OTHERS = ['command', 'config', 'servers', 'working-directory', 'annotate-file'] as const;

/** Has to match action.yml. */
export const INPUT_NAMES = [...FLAGS, ...VALUES, ...OTHERS] as const;

export type InputName = (typeof INPUT_NAMES)[number];

export type Inputs = (name: InputName) => string;

/** The runner passes inputs as environment variables. An input that was not set is empty. */
export function inputsFrom(environment: NodeJS.ProcessEnv): Inputs {
  return (name) => (environment[`INPUT_${name.toUpperCase()}`] ?? '').trim();
}

/** Turns the inputs into a command line, so both follow the same rules. */
export function readCheckCommand(input: Inputs): CheckCommand {
  const server = splitCommand(input('command'));
  const config = input('config');
  if (server.length > 0 === (config !== '')) {
    throw new UsageError('Set either the input "command" or the input "config".');
  }

  const options = [
    ...FLAGS.filter((name) => isTrue(name, input(name))).map((name) => `--${name}`),
    ...VALUES.filter((name) => input(name) !== '').map((name) => `--${name}=${input(name)}`),
    ...lines(input('servers')).map((name) => `--server=${name}`),
  ];
  const command = parseArguments(
    config === '' ? [...options, '--', ...server] : [...options, `--config=${config}`],
  );
  if (command.mode !== 'check') throw new Error(`Unexpected mode: ${command.mode}`);
  return command;
}

/**
 * Splits at whitespace. Quotes keep words together and everything else is literal, so that paths
 * with backslashes work.
 */
export function splitCommand(text: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (const char of text) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else word = (word ?? '') + char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (quote !== undefined) throw new UsageError(`The input "command" lacks a closing ${quote}`);
  if (word !== undefined) words.push(word);
  return words;
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function isTrue(name: string, text: string): boolean {
  if (!/^(?:true|false|)$/i.test(text)) {
    throw new UsageError(`The input "${name}" needs true or false, not "${text}".`);
  }
  return text.toLowerCase() === 'true';
}
