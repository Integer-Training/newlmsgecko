import { classroomio } from '$lib/utils/services/api';
import { call } from './call';

// Gecko Apprenticeships — client for the admin Tutors tab (list, a programme's tutors, learners to assign) and for
// creating a tutor account. Shapes mirror apps/api/src/services/apprenticeship/tutors.ts.

export interface ApprTutorRow {
  id: string;
  name: string;
  email: string | null;
  programmes: { id: string; name: string }[];
  learnerCount: number;
}

export interface ProgrammeTutorRef {
  id: string;
  name: string;
}

export interface AssignableEnrolment {
  enrolmentId: string;
  learnerId: string;
  learnerName: string;
  programmeId: string;
  programmeTitle: string;
  hasNamedTutor: boolean;
}

export interface CreatedTutor {
  userId: string;
  name: string;
  temporaryPassword: string;
}

class ApprTutorsAdminApi {
  list() {
    return call<ApprTutorRow[]>(() => classroomio.apprenticeship.tutors.$get());
  }

  programmeTutors(programmeId: string) {
    return call<{ tutors: ProgrammeTutorRef[] }>(() =>
      classroomio.apprenticeship.programmes[':id'].tutors.$get({ param: { id: programmeId } })
    );
  }

  setProgrammeTutors(programmeId: string, tutorIds: string[]) {
    return call<{ tutors: ProgrammeTutorRef[] }>(() =>
      classroomio.apprenticeship.programmes[':id'].tutors.$put({ param: { id: programmeId }, json: { tutorIds } })
    );
  }

  assignableLearners(programmeIds: string[]) {
    return call<AssignableEnrolment[]>(() =>
      classroomio.apprenticeship.tutors['assignable-learners'].$get({
        query: { programmeIds: programmeIds.join(',') }
      })
    );
  }

  /** Creates the tutor account (email is OFF: the caller shows the temporary password once, never logs it). */
  createTutor(input: { firstName: string; lastName: string; email: string }) {
    return call<CreatedTutor>(() => classroomio.organization.management.tutors.$post({ json: input }));
  }
}

export const apprTutorsAdminApi = new ApprTutorsAdminApi();
