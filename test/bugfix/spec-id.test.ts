import { describe, it, expect } from 'vitest';
import { SPEC_ID_NAMESPACE, specIdFor, specIdName } from '../../src/bugfix/spec-id.js';

describe('specIdFor', () => {
  it('pins the Bugfix_Spec_Id for violation 7 of req-96', () => {
    expect(specIdFor(7, 'req-96')).toBe('9786b170-0a66-5390-b66c-bdbad164cfaf');
  });

  it('builds the name from the violation id and check id', () => {
    expect(specIdName(7, 'req-96')).toBe('7:req-96');
  });

  it('keeps the SpecHunter_Namespace fixed', () => {
    expect(SPEC_ID_NAMESPACE).toBe('1523e4e2-49ef-474d-ae76-ec5a4001adf7');
  });
});
