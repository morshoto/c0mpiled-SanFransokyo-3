import { chromium } from '@playwright/test';
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const context=await browser.newContext({viewport:{width:1920,height:1080},recordVideo:{dir:'artifacts/orbit-demo',size:{width:1920,height:1080}}});
const page=await context.newPage(); await page.goto('http://127.0.0.1:5173/',{waitUntil:'networkidle'}); await page.waitForTimeout(4000);
const res=await page.request.post('http://127.0.0.1:5173/api/control',{data:{action:'start',mode:'RULES',seed:20261205}}); const data=await res.json(); console.log('start',res.status(),data.frame.world.simulationId); await page.request.post('http://127.0.0.1:5173/api/control',{data:{action:'speed',speed:2,simulationId:data.frame.world.simulationId}});
for(let i=0;i<90;i++){await page.waitForTimeout(1000); if(i%10===0){let b=await (await page.request.get('http://127.0.0.1:5173/api/bootstrap')).json(); console.log(i,b.frame.message,b.frame.plan?.phase)} if(i===54) await page.getByRole('tab',{name:'Dashboard'}).click();}
await page.screenshot({path:'artifacts/orbit-demo/dashboard.png'}); await context.close(); await browser.close();
