import { BLS12_381_R } from '@moor/circuits';

import { SCALAR_BYTES } from './zkey';

export type CircuitInput = Record<string, bigint | bigint[] | bigint[][]>;

/** What a program compiled by circom exports. Values pass through a shared buffer, 32 bits at a time. */
interface CircomProgram {
  init(sanityCheck: number): void;
  getFieldNumLen32(): number;
  getInputSize(): number;
  getInputSignalSize(high: number, low: number): number;
  setInputSignal(high: number, low: number, index: number): void;
  readSharedRWMemory(index: number): number;
  writeSharedRWMemory(index: number, value: number): void;
  getWitnessSize(): number;
  getWitness(index: number): void;
}

const WORDS = SCALAR_BYTES / 4;

/** 64-bit FNV-1a, by which circom names input signals. */
function signalHash(name: string): [high: number, low: number] {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(name)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return [Number(hash >> 32n), Number(hash & 0xffffffffn)];
}

/**
 * Every signal of the circuit for this input, as plain integers of 32 bytes: the constant 1, the public signals, then the
 * private ones. Throws when the input does not satisfy the circuit.
 */
export function computeWitness(circuit: WebAssembly.Module, input: CircuitInput): Uint8Array {
  const quiet = () => undefined;
  const { exports } = new WebAssembly.Instance(circuit, {
    runtime: {
      exceptionHandler: (code: number) => {
        throw new Error(`the input does not satisfy the circuit (code ${code})`);
      },
      printErrorMessage: quiet,
      writeBufferMessage: quiet,
      showSharedRWMemory: quiet,
    },
  });
  const program = exports as unknown as CircomProgram;
  if (program.getFieldNumLen32() !== WORDS) throw new Error('unexpected field size');
  program.init(1);

  let given = 0;
  for (const [name, value] of Object.entries(input)) {
    const values = [value].flat(2);
    const [high, low] = signalHash(name);
    if (program.getInputSignalSize(high, low) !== values.length) {
      throw new Error(`wrong number of values for ${name}`);
    }
    values.forEach((v, i) => {
      if (v < 0n || v >= BLS12_381_R) throw new Error(`a value of ${name} is out of range`);
      for (let word = 0; word < WORDS; word++) {
        program.writeSharedRWMemory(word, Number((v >> BigInt(32 * word)) & 0xffffffffn));
      }
      program.setInputSignal(high, low, i);
    });
    given += values.length;
  }
  if (given !== program.getInputSize()) throw new Error('not every signal was given');

  const size = program.getWitnessSize();
  const witness = new DataView(new ArrayBuffer(size * SCALAR_BYTES));
  for (let i = 0; i < size; i++) {
    program.getWitness(i);
    for (let word = 0; word < WORDS; word++) {
      witness.setUint32(i * SCALAR_BYTES + 4 * word, program.readSharedRWMemory(word), true);
    }
  }
  return new Uint8Array(witness.buffer);
}
