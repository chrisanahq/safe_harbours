import { describe, expect, it } from 'vitest';
import {
  MAX_RESUME_BYTES,
  RESUME_TYPES,
  applicationBody,
  applicationRows,
  checkResume,
  experienceYears,
  readApplication,
  sha256Hex,
  type Applicant,
} from './job-application';

/** A submitted form: one value per name, or several for a repeated one. */
function form(fields: Record<string, string | string[]>) {
  const get = (name: string) => {
    const v = fields[name] as string | string[] | undefined;
    return typeof v === 'string' ? v : (v?.[0] ?? '');
  };
  const getAll = (name: string) => {
    const v = fields[name] as string | string[] | undefined;
    return typeof v === 'string' ? [v] : (v ?? []);
  };
  return readApplication(get, getAll);
}

const bytes = (...start: number[]) => new Uint8Array([...start, 0x31, 0x32, 0x33]);
const PDF = bytes(0x25, 0x50, 0x44, 0x46, 0x2d);
const DOCX = bytes(0x50, 0x4b, 0x03, 0x04);

describe('reading the answers', () => {
  it('reads every answer as given', () => {
    expect(
      form({
        cywDiploma: 'yes',
        atRiskExperience: 'no',
        experienceYears: '4.25',
        settings: ['school', 'group_home', 'other'],
        settingsOther: '  Summer camp ',
        preference: 'part_time',
        canCommuteOrRelocate: 'yes',
        consentToChecks: 'yes',
      }),
    ).toEqual({
      cywDiploma: true,
      atRiskExperience: false,
      experienceYears: 4.3,
      settings: ['group_home', 'school', 'other'],
      settingsOther: 'Summer camp',
      preference: 'part_time',
      canCommuteOrRelocate: true,
      consentToChecks: true,
    });
  });

  it('reads anything missing or unexpected as not answered, and an unticked box as not answered, never "no"', () => {
    expect(form({ cywDiploma: 'maybe', settings: ['school', 'nowhere', 'school'], settingsOther: '  ', preference: 'weekends' })).toEqual({
      cywDiploma: null,
      atRiskExperience: null,
      experienceYears: null,
      settings: ['school'],
      settingsOther: '',
      preference: null,
      canCommuteOrRelocate: null,
      consentToChecks: null,
    });
  });

  it('counts what is typed for "other" as ticking Other', () => {
    expect(form({ settings: ['school'], settingsOther: ' Summer camp ' })).toMatchObject({ settings: ['school', 'other'], settingsOther: 'Summer camp' });
  });

  it('takes 0 to 60 years, to one decimal place', () => {
    expect(experienceYears('0')).toBe(0);
    expect(experienceYears(' 60 ')).toBe(60);
    expect(experienceYears('2.04')).toBe(2);
    expect(experienceYears('.5')).toBe(0.5);
    expect(experienceYears('61')).toBeNull();
    expect(experienceYears('-1')).toBeNull();
    expect(experienceYears('five')).toBeNull();
    expect(experienceYears('1e2')).toBeNull();
    expect(experienceYears('')).toBeNull();
  });
});

describe('the résumé', () => {
  it('takes a PDF or a Word (.docx) file whose first bytes agree with its name', () => {
    expect(checkResume('Sam Lee CV.pdf', PDF)).toEqual({ fileName: 'Sam Lee CV.pdf', contentType: RESUME_TYPES.pdf });
    expect(checkResume('cv.DOCX', DOCX)).toEqual({ fileName: 'cv.DOCX', contentType: RESUME_TYPES.docx });
    expect(checkResume('cv.docx', bytes(0x50, 0x4b, 0x05, 0x06))?.contentType).toBe(RESUME_TYPES.docx);
  });

  it('refuses any other file, or one whose name and bytes disagree', () => {
    expect(checkResume('cv.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBeNull();
    expect(checkResume('cv.pdf', DOCX)).toBeNull();
    expect(checkResume('cv.docx', PDF)).toBeNull();
    expect(checkResume('cv.docx', bytes(0x50, 0x4b, 0x07, 0x08))).toBeNull();
    expect(checkResume('cv.png', PDF)).toBeNull();
    expect(checkResume('cv', PDF)).toBeNull();
  });

  it('refuses an empty file and one over 10 MB', () => {
    expect(checkResume('cv.pdf', new Uint8Array())).toBeNull();
    const big = new Uint8Array(MAX_RESUME_BYTES + 1);
    big.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    expect(checkResume('cv.pdf', big)).toBeNull();
    expect(checkResume('cv.pdf', big.subarray(0, MAX_RESUME_BYTES))).not.toBeNull();
  });

  it('sends a plain name instead of one with a control or invisible character, or over 255 characters', () => {
    expect(checkResume('cv\n.pdf', PDF)?.fileName).toBe('resume.pdf');
    expect(checkResume('cv\u202Efdp.exe.pdf', PDF)?.fileName).toBe('resume.pdf');
    expect(checkResume('../../cv.pdf', PDF)?.fileName).toBe('resume.pdf');
    expect(checkResume('C:\\cv.pdf', PDF)?.fileName).toBe('resume.pdf');
    expect(checkResume(`${'a'.repeat(252)}.pdf`, PDF)?.fileName).toBe('resume.pdf');
    expect(checkResume(`${'a'.repeat(251)}.pdf`, PDF)?.fileName).toBe(`${'a'.repeat(251)}.pdf`);
    expect(checkResume('Émilie Côté.docx', DOCX)?.fileName).toBe('Émilie Côté.docx');
  });

  it('hashes the exact bytes as FileDrop checks them', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

const applicant = (over: Partial<Applicant> = {}): Applicant => ({
  first: 'Sam',
  last: 'Lee',
  email: 'sam@example.org',
  phone: '(905) 555-0100',
  message: '',
  application: form({}),
  job: null,
  ...over,
});

describe('what FileDrop gets', () => {
  it('is a job application with the answers given, and the résumé described', () => {
    const body = JSON.parse(
      applicationBody(
        applicant({ message: ' Hello ', application: form({ cywDiploma: 'no', experienceYears: '3', settings: ['other'], settingsOther: 'Camp', consentToChecks: 'yes' }) }),
        { fileName: 'cv.pdf', contentType: RESUME_TYPES.pdf, contentLength: 8, sha256: 'a'.repeat(64) },
      ),
    ) as unknown;
    expect(body).toEqual({
      type: 'enquiry.job_application',
      data: {
        first: 'Sam',
        last: 'Lee',
        email: 'sam@example.org',
        phone: '(905) 555-0100',
        message: 'Hello',
        application: { cywDiploma: false, experienceYears: 3, settings: ['other'], settingsOther: 'Camp', consentToChecks: true },
        resume: { fileName: 'cv.pdf', contentType: RESUME_TYPES.pdf, contentLength: 8, sha256: 'a'.repeat(64) },
      },
    });
  });

  it('names the job page the person applied from, when it is known and complete', () => {
    const job = { title: 'Child and Youth Worker', url: 'https://www.example.org/careers/child-and-youth-worker' };
    const body = (a: Applicant) => (JSON.parse(applicationBody(a, null)) as { data: Record<string, unknown> }).data;
    expect(body(applicant({ job })).job).toEqual(job);
    expect(body(applicant({ job: null }))).not.toHaveProperty('job');
    expect(body(applicant({ job: { ...job, title: ' ' } }))).not.toHaveProperty('job');
    expect(body(applicant({ job: { ...job, url: 'http://www.example.org/careers/x' } }))).not.toHaveProperty('job');
    // Within FileDrop's limits: the title cut to 254, an address over 2,048 left out, no NUL, no other keys.
    expect((body(applicant({ job: { ...job, title: `${'a'.repeat(253)} b` } })).job as { title: string }).title).toBe('a'.repeat(253));
    expect(body(applicant({ job: { ...job, url: `https://www.example.org/${'x'.repeat(2025)}` } }))).not.toHaveProperty('job');
    expect(body(applicant({ job: { ...job, url: `https://www.example.org/${'x'.repeat(2024)}` } })).job).toBeDefined();
    expect(body(applicant({ job: { ...job, title: 'Cook\u0000' } })).job).toEqual({ ...job, title: 'Cook' });
    expect(body(applicant({ job: { ...job, extra: 'x' } as typeof job })).job).toEqual(job);
  });

  it('leaves out blank fields, the NUL character, and the answers and résumé when there are none', () => {
    const body = JSON.parse(applicationBody(applicant({ last: ' \u0000 ', phone: '' }), null)) as { data: Record<string, unknown> };
    expect(body.data).toEqual({ first: 'Sam', email: 'sam@example.org' });
  });
});

describe("HR's email", () => {
  it('lists every question with its answer, naming the job’s town', () => {
    const rows = applicationRows(form({ atRiskExperience: 'yes', settings: ['foster_care', 'school'], preference: 'full_time', canCommuteOrRelocate: 'yes' }), 'Hamilton, ON');
    expect(rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
      'CYW diploma: Not answered',
      'At-risk experience: Yes',
      'Years of experience: Not answered',
      'Where: Foster care, School setting',
      'Preference: Full Time',
      'Commute: Yes',
      'Consent to checks: Not ticked',
    ]);
    expect(rows.find((r) => r.label === 'Commute')?.question).toBe('I can commute or relocate to Hamilton, ON.');
  });
});

it('omits answers and email rows for questions a general role never asks', () => {
  const job = { general: true, employment: 'PART_TIME' };
  const answers = readApplication((key) => key === 'preference' ? 'full_time' : 'yes', () => ['school'], job);
  expect(answers).toMatchObject({ settings: [], cywDiploma: null, consentToChecks: null, preference: null });
  expect(applicationRows(answers, 'Hamilton, ON', job).map((row) => row.label)).toEqual(['Commute']);
});
