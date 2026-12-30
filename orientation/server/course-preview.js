import {hasVersions} from './cycles.js';
import {publicCourse} from './manifest.js';
import {newHireVersion} from './new-hires.js';
import {requireValue} from './values.js';

// Without an override, the restaurant's first-shift Stories release is the
// preview target. No learner assignment or personal progress is consulted.
const firstShiftVersion='2026-12-16-first-shift-shift-leader';
export async function publishedPreviewVersion(db){
  const unavailable='The Stories orientation is not available yet. Please check back after it is published.';
  requireValue(await hasVersions(db),503,unavailable);
  const {rows:[publication]}=await db.query(`SELECT v.version,v.manifest FROM orientation.course_versions v
    WHERE v.version=$1 AND (SELECT s.status FROM orientation.course_version_status s
      WHERE s.version=v.version ORDER BY s.id DESC LIMIT 1)='published'`,[newHireVersion()??firstShiftVersion]);
  requireValue(publication,503,unavailable);
  return publication;
}

export async function managerCoursePreview(db){
  const {version,manifest}=await publishedPreviewVersion(db);
  const material=publicCourse(manifest);
  const steps=material.steps.map((step,i)=>{
    if(step.kind!=='quiz')return step;
    const {answer,explanation}=manifest.steps[i];
    return {...step,answer,explanation:explanation||''};
  });
  return {...material,steps,version,total:steps.length,cycle:1,cycleKey:'preview:'+version,initial:0,signoff:null,preview:true};
}
