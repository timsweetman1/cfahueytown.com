// The one accessibility check every OD-2 screen runs (Q01): axe at WCAG 2.2 AA,
// plus no horizontal overflow at the spec's widths. Specs call these after the
// screen has settled; a failure lists each rule and the elements it flagged.
import AxeBuilder from '@axe-core/playwright';
import {expect,type Page} from '@playwright/test';

export const wcagTags=['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'];

export async function expectAccessible(page:Page,{include,exclude=[]}:{include?:string,exclude?:string[]}={}){
  let scan=new AxeBuilder({page}).withTags(wcagTags);
  if(include)scan=scan.include(include);
  for(const selector of exclude)scan=scan.exclude(selector);
  const {violations}=await scan.analyze();
  expect(violations.map(v=>({rule:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target.join(' '))})),
    'axe WCAG 2.2 AA violations').toEqual([]);
}

export async function expectNoHorizontalOverflow(page:Page){
  const {scroll,client}=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
  expect(scroll,'page is wider than the viewport').toBeLessThanOrEqual(client);
}
