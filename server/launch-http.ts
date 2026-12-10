import type { Request, Response, Router } from 'express'
import { z } from 'zod'
import { businessInput, holdInput, inquiryDecision, inquiryInput, retailerProfileInput,
  retentionInput, retentionRun, serviceInput, siteInput } from '../shared/launch.ts'
import { rateInput, services } from '../shared/domain.ts'
import type { Database } from './db.ts'
import { param, validate, type Endpoint } from './http.ts'
import { inbox, launchSettings, publicLaunch, retailerInfo, reviewInquiry, runRetention, saveBusiness, saveDefaultRate,
  savePickup, saveRetailerInfo, saveRetention, saveService, setPrivacyHold, submitInquiry } from './launch.ts'

export function registerLaunch(api: Router, db: Database, auth: (handler: Endpoint) => (req:Request,res:Response) => Promise<void>,
  options:{demo:boolean; origin?:string; limit:(key:string,max:number)=>void}) {
  api.get('/public/profile',async (_req,res) => { res.json(await publicLaunch(db,options.demo,options.origin)) })
  api.post('/public/inquiries',async (req,res) => {
    options.limit('inquiry:' + req.ip,10)
    await submitInquiry(db,options.demo,validate(inquiryInput,req.body))
    res.status(202).json({})
  })
  api.get('/system/settings',auth(async (_req,_res,actor) => launchSettings(db,actor)))
  api.put('/system/business',auth(async (req,_res,actor) => saveBusiness(db,actor,validate(businessInput,req.body))))
  api.put('/system/services/:service',auth(async (req,_res,actor) =>
    saveService(db,actor,validate(z.enum(services),req.params.service),validate(serviceInput,req.body))))
  api.put('/system/default-rates/:service',auth(async (req,_res,actor) =>
    saveDefaultRate(db,actor,validate(z.enum(services),req.params.service),validate(rateInput,req.body))))
  api.get('/system/inquiries',auth(async (_req,_res,actor) => inbox(db,actor)))
  api.patch('/system/inquiries/:id',auth(async (req,_res,actor) => {
    const { action,reason }=validate(inquiryDecision,req.body)
    return reviewInquiry(db,actor,param(req),action,reason)
  }))
  api.put('/system/retention',auth(async (req,_res,actor) => saveRetention(db,actor,validate(retentionInput,req.body))))
  api.post('/system/retention/run',auth(async (req,_res,actor) => {
    const form=validate(retentionRun,req.body)
    return runRetention(db,actor,form.preview,form.reason)
  }))
  api.post('/system/retention/hold',auth(async (req,_res,actor) => setPrivacyHold(db,actor,validate(holdInput,req.body))))
  api.get('/retailer/profile',auth(async (_req,_res,actor) => retailerInfo(db,actor)))
  api.put('/retailer/profile',auth(async (req,_res,actor) => saveRetailerInfo(db,actor,validate(retailerProfileInput,req.body))))
  api.post('/retailer/pickups',auth(async (req,_res,actor) => savePickup(db,actor,validate(siteInput,req.body))))
  api.put('/retailer/pickups/:id',auth(async (req,_res,actor) => savePickup(db,actor,validate(siteInput,req.body),param(req))))
}
