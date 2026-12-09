import { PageHead } from '../components/ui';
import { SyllabusProgressList } from '../components/ClassLog';

/** Phase 46: how far each active batch has got through its course syllabus, batches behind first. */
export default function SyllabusProgress() {
  return <>
    <PageHead title="Syllabus progress" sub="Topics covered in each batch from the trainers' class logs. A batch is flagged when classes held have passed two or more topics it has not covered." />
    <SyllabusProgressList />
  </>;
}
