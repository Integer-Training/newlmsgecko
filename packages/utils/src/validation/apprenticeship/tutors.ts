import * as z from 'zod';

// Gecko Apprenticeships — programme tutors (assignment like a course's tutors) and an apprentice's named tutors.

export const ZTutorIdParam = z.object({ tutorId: z.uuid() });

export const ZTutorProgrammesPut = z.object({
  programmeIds: z
    .array(z.uuid())
    .max(500)
    .transform((ids) => [...new Set(ids)])
});
export type TutorProgrammesPutInput = z.infer<typeof ZTutorProgrammesPut>;

export const ZEnrolmentTutorParam = z.object({ id: z.uuid(), tutorId: z.uuid() });

export const ZEnrolmentTutorAdd = z.object({ tutorId: z.uuid() });
export type EnrolmentTutorAddInput = z.infer<typeof ZEnrolmentTutorAdd>;

// Programme → tutors (Apprenticeships › Tutors tab): set a programme's tutors, and list assignable enrolments.
export const ZProgrammeTutorsPut = z.object({
  tutorIds: z
    .array(z.uuid())
    .max(200)
    .transform((ids) => [...new Set(ids)])
});
export type ProgrammeTutorsPutInput = z.infer<typeof ZProgrammeTutorsPut>;

export const ZAssignableQuery = z.object({
  programmeIds: z
    .string()
    .max(2000)
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(z.uuid()).max(50))
});
