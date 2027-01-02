import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import Layout from './components/Layout';
import P63Tools from './pages/P63Tools';
import CompanyLibrary from './pages/CompanyLibrary';
import { CounselBook, FaceKiosk, KidPage, StatusPage } from './pages/P63Public';
import { Skeleton } from './components/ui';
import Account from './pages/Account';
import Audit from './pages/Audit';
import SystemStatus from './pages/SystemStatus';
import Billing from './pages/Billing';
import { PlatformBilling, PlatformHealth } from './pages/Platform';
import Fees from './pages/Fees';
import Branding from './pages/Branding';
import SignInSettings from './pages/SignInSettings';
import Holidays from './pages/Holidays';
import SchoolGrades from './pages/SchoolGrades';
import SyllabusProgress from './pages/SyllabusProgress';
import Competitions from './pages/Competitions';
import EventPublic from './pages/EventPublic';
import AdmissionForm from './pages/AdmissionForm';
import MyFees from './pages/MyFees';
import Reminders from './pages/Reminders';
import ImportLearners from './pages/ImportLearners';
import BatchDetail from './pages/BatchDetail';
import Batches from './pages/Batches';
import Catalog from './pages/Catalog';
import Dashboard from './pages/Dashboard';
import Learner360 from './pages/Learner360';
import Learners from './pages/Learners';
import Login from './pages/Login';
import Classrooms from './pages/Classrooms';
import Classroom from './pages/Classroom';
import Assignment from './pages/Assignment';
import { Learn, LearnCourse, PreviewCourse } from './pages/Learn';
import TeamTraining from './pages/TeamTraining';
import CourseStudio from './pages/CourseStudio';
import CourseCatalog from './pages/CourseCatalog';
import CourseLanding from './pages/CourseLanding';
import LearningRecord from './pages/LearningRecord';
import Courses from './pages/Courses';
import Messages from './pages/Messages';
import QuestionBank from './pages/QuestionBank';
import Checkin from './pages/Checkin';
import Timetable from './pages/Timetable';
import Achievements from './pages/Achievements';
import Gamification from './pages/Gamification';
import Analytics from './pages/Analytics';
import Reports from './pages/Reports';
import Communication from './pages/Communication';
import CampaignDetail from './pages/CampaignDetail';
import Leads from './pages/Leads';
import FollowUps from './pages/FollowUps';
import Tags from './pages/Tags';
import Notifications from './pages/Notifications';
import Portal from './pages/Portal';
import QuizPage from './pages/QuizPage';
import MyAssignments from './pages/MyAssignments';
import MyClasses from './pages/MyClasses';
import Organizations from './pages/Organizations';
import Parents from './pages/Parents';
import Teachers from './pages/Teachers';
import Users from './pages/Users';
import MyReport from './pages/MyReport';
import ProgressNotes from './pages/ProgressNotes';
import { MyPortfolio, PortfolioReview } from './pages/PortfolioPages';
import Demo from './pages/Demo';
import DemoBooking from './pages/DemoBooking';
import DemoManage from './pages/DemoManage';
import RobotShare from './pages/RobotShare';
import DemoCalls from './pages/DemoCalls';
import Sales from './pages/Sales';
import { AdAutopilotPage } from './pages/AdAutopilot';
import { CallsPage, EmiPage, LessonPlansPage, OwnerAlertsPage, PtmPage, TermReportsPage } from './pages/Phase64';
import DemoRun from './pages/DemoRun';
import DemoHours from './pages/DemoHours';
import DemoMy from './pages/DemoMy';
import PartnerReport from './pages/PartnerReport';
import { CheckinPage, OwnerReportPage, ProgressPage, RenewPage } from './pages/GrowPublic';
import DemoKeep from './pages/DemoKeep';
import Highlights from './pages/Highlights';
import Bots from './pages/Bots';
import BotEditor from './pages/BotEditor';
import BotInbox from './pages/BotInbox';
import Workshops from './pages/Workshops';
import Privacy from './pages/Privacy';
import Alerts from './pages/Alerts';
import { ExpensesProfit, FranchisePage, SchoolPipeline, SignPage } from './pages/growthPages';
import { HrmsHome, MyAnnouncements, MyAttendance, MyDocuments, MyHr, MyLeave, MyPayslips, MyTasks, Recognition } from './pages/hrms/HrSelf';
import { HrAnnouncements, HrApprovals, HrAttendance, HrDashboard, HrEmployee, HrEmployees, HrTasks } from './pages/hrms/HrAdmin';
import { HrAttendanceCalendar } from './pages/hrms/HrAttendanceCalendar';
import { HrAnalytics, HrPayroll, HrSettings } from './pages/hrms/HrMore';
import { HrTracking, MyTracking } from './pages/hrms/HrTracking';
import { HrAssets, HrForm16, HrLifecycle, HrLoans, HrPulse, HrSalaryChanges } from './pages/hrms/HrLife';
import { MyAssets, MyExit, MyFeedback, MyLoans, MySalary, PublicCareers } from './pages/hrms/MyLife';
import { HrBeats, HrFieldSetup } from './pages/hrms/HrField';
import { HrLeaveCalendar, HrPayExtras, HrPeopleRules, HrRoster, HrSurveys, HrTargets } from './pages/hrms/HrWork';
import { MyPlan, MyRoster, MySurveys, MyTargets, MyTax, MyTeam } from './pages/hrms/MyField';
import { OwnerToday } from './pages/OwnerToday';
import { BranchCompare } from './pages/BranchCompare';
import { Hr12BB, HrApprovalInbox, HrAttrition, HrBankFile, HrExtraTime, HrHeadcount, HrMilestones, HrNineBox, HrOkrs, HrSkills, HrStatutory, HrSubstitutes, HrTimesheets, HrTrainerProfit, HrTravel } from './pages/hrms/Hr61';
import { My12BB, MyExitInterview, MyExtraTime, MySkills, MySubstitute, MyTimesheet, MyTravel } from './pages/hrms/My61';
import { HrHelpdesk, HrHiring, HrLetters, HrMoney, HrOnboarding, HrOrgChart, HrPlaces, HrReviews, HrTraining, MyChecklist, MyClaims, MyHelpdesk, MyInterviews, MyLetters, MyReviews, PublicHrLetter } from './pages/hrms/HrExtras';
import { SecuritySettings } from './pages/twoStep';
import { MyWorkshops } from './pages/workshopTools';
import Engage from './pages/Engage';
import { ContactProfile } from './pages/EngageContacts';
import { CampaignReport, CampaignWizard } from './pages/EngageCampaigns';
import { WorkflowBuilder } from './pages/EngageWorkflows';
import Broadcasts from './pages/Broadcasts';
import Sequences from './pages/Sequences';
import TeamScorecard from './pages/TeamScorecard';
import LandingPages, { LandingEditor } from './pages/LandingPages';
import LandingPublic from './pages/LandingRender';
import CampaignResults from './pages/CampaignResults';
import ParentHome, { ShowcasePage } from './pages/ParentHome';
import FamilyDesk from './pages/FamilyDesk';
import Operations from './pages/Operations';
import Payroll from './pages/Payroll';
import Certificates from './pages/Certificates';
import MyCertificates from './pages/MyCertificates';
import VerifyCertificate from './pages/VerifyCertificate';
import { ForgotPassword, ResetPassword } from './pages/PasswordReset';
import { ErrorState } from './components/ui';
import { ApiError } from './api';
import type { ReactNode } from 'react';

function Guard({ perm, roles, children }: { perm?: string; roles?: string[]; children: ReactNode }) {
  const { can, hasRole } = useAuth();
  if ((perm && !can(perm)) || (roles && !hasRole(...roles))) return <ErrorState error={new ApiError(403, 'FORBIDDEN', 'Your role does not include this area.')} />;
  return <>{children}</>;
}

/** HRMS SJ payroll: HR (hr:read) or the owner/admin who confirms payments (hr:payroll_confirm). */
function PayrollGuard({ children }: { children: ReactNode }) {
  const { canAny } = useAuth();
  if (!canAny('hr:read', 'hr:payroll_confirm')) return <ErrorState error={new ApiError(403, 'FORBIDDEN', 'Your role does not include this area.')} />;
  return <>{children}</>;
}

export default function App() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  // Pages that work without signing in (certificate check, password reset).
  if (loc.pathname === '/verify' || loc.pathname.startsWith('/verify/')) return <Routes><Route path="/verify/:code?" element={<VerifyCertificate />} /></Routes>;
  if (loc.pathname.startsWith('/renew/')) return <Routes><Route path="/renew/:token" element={<RenewPage />} /></Routes>;
  if (loc.pathname.startsWith('/week/')) return <Routes><Route path="/week/:token" element={<ProgressPage />} /></Routes>;
  if (loc.pathname.startsWith('/checkin/')) return <Routes><Route path="/checkin/:token" element={<CheckinPage />} /></Routes>;
  if (loc.pathname.startsWith('/owner-report/')) return <Routes><Route path="/owner-report/:token" element={<OwnerReportPage />} /></Routes>;
  if (loc.pathname.startsWith('/partner/')) return <Routes><Route path="/partner/:token" element={<PartnerReport />} /></Routes>;
  if (loc.pathname.startsWith('/counsel/')) return <Routes><Route path="/counsel/:slug" element={<CounselBook />} /></Routes>;
  if (loc.pathname.startsWith('/kid/')) return <Routes><Route path="/kid/:token" element={<KidPage />} /></Routes>;
  if (loc.pathname === '/status') return <StatusPage />;
  if (loc.pathname === '/kiosk/face') return <FaceKiosk />;
  if (loc.pathname.startsWith('/robot/')) return <Routes><Route path="/robot/:token" element={<RobotShare />} /></Routes>;
  if (loc.pathname.startsWith('/sign/')) return <Routes><Route path="/sign/:token" element={<SignPage />} /></Routes>;
  if (loc.pathname.startsWith('/careers/')) return <Routes><Route path="/careers/:slug" element={<PublicCareers />} /><Route path="/careers/:slug/:jobId" element={<PublicCareers />} /></Routes>;
  if (loc.pathname.startsWith('/hr-letter/')) return <Routes><Route path="/hr-letter/:token" element={<PublicHrLetter />} /></Routes>;
  if (loc.pathname.startsWith('/admission/')) return <Routes><Route path="/admission/:slug" element={<AdmissionForm />} /></Routes>;
  if (loc.pathname.startsWith('/home/')) return <Routes><Route path="/home/:token" element={<ParentHome />} /></Routes>;
  if (loc.pathname.startsWith('/showcase/')) return <Routes><Route path="/showcase/:org" element={<ShowcasePage />} /></Routes>;
  if (loc.pathname.startsWith('/l/')) return <Routes><Route path="/l/:org/:page" element={<LandingPublic />} /></Routes>;
  if (loc.pathname.startsWith('/events/')) return <Routes><Route path="/events/:org" element={<EventPublic />} /><Route path="/events/:org/:slug" element={<EventPublic />} /></Routes>;
  if (loc.pathname.startsWith('/book-demo/')) return <Routes><Route path="/book-demo/manage/:token" element={<DemoManage />} /><Route path="/book-demo/:slug" element={<DemoBooking />} /></Routes>;
  if (!me && !loading && loc.pathname === '/forgot-password') return <ForgotPassword />;
  if (!me && !loading && loc.pathname === '/reset-password') return <ResetPassword />;
  if (loading) return <div style={{ padding: 40 }}><Skeleton h={24} w={240} /></div>;
  if (!me) return loc.pathname === '/login' ? <Login /> : <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (loc.pathname === '/login') return <Navigate to="/" replace />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="learners" element={<Guard perm="learner:read"><Learners /></Guard>} />
        <Route path="tools/:tool" element={<P63Tools />} />
        <Route path="library" element={<CompanyLibrary />} />
        <Route path="learners/import" element={<Guard perm="learner:create"><ImportLearners /></Guard>} />
        <Route path="learners/:id" element={<Learner360 />} />
        <Route path="parents" element={<Guard perm="parent:read"><Parents /></Guard>} />
        <Route path="batches" element={<Guard perm="batch:read"><Batches /></Guard>} />
        <Route path="batches/:id" element={<BatchDetail />} />
        <Route path="classes" element={<MyClasses />} />
        <Route path="fees" element={<Guard perm="fee:read"><Fees /></Guard>} />
        <Route path="my-report" element={<Guard roles={['learner', 'parent']}><MyReport /></Guard>} />
        <Route path="my-portfolio" element={<Guard roles={['learner', 'parent']}><MyPortfolio /></Guard>} />
        <Route path="progress" element={<Guard perm="classroom:manage"><ProgressNotes /></Guard>} />
        <Route path="portfolio/review" element={<Guard perm="portfolio:review"><PortfolioReview /></Guard>} />
        <Route path="demo" element={<Guard perm="crm:read"><Demo /></Guard>} />
        <Route path="demo/calls" element={<Guard perm="crm:read"><DemoCalls /></Guard>} />
        <Route path="demo/keep" element={<Guard perm="crm:read"><DemoKeep /></Guard>} />
        <Route path="highlights" element={<Guard perm="classroom:manage"><Highlights /></Guard>} />
        <Route path="engage" element={<Guard perm="engage:read"><Engage /></Guard>} />
        <Route path="engage/:tab" element={<Guard perm="engage:read"><Engage /></Guard>} />
        <Route path="engage/contacts/:phone" element={<Guard perm="crm:read"><ContactProfile /></Guard>} />
        <Route path="engage/campaigns/new" element={<Guard perm="comms:campaign"><CampaignWizard /></Guard>} />
        <Route path="engage/campaigns/:id/edit" element={<Guard perm="comms:campaign"><CampaignWizard /></Guard>} />
        <Route path="engage/campaigns/:id" element={<Guard perm="engage:read"><CampaignReport /></Guard>} />
        <Route path="engage/workflows/:id" element={<Guard perm="engage:read"><WorkflowBuilder /></Guard>} />
        <Route path="bots" element={<Guard perm="crm:read"><Bots /></Guard>} />
        <Route path="bots/inbox" element={<Guard perm="crm:read"><BotInbox /></Guard>} />
        <Route path="workshops" element={<Guard perm="crm:read"><Workshops /></Guard>} />
        <Route path="my-workshops" element={<Guard roles={['teacher']}><MyWorkshops /></Guard>} />
        <Route path="settings/privacy" element={<Guard perm="privacy:manage"><Privacy /></Guard>} />
        <Route path="settings/alerts" element={<Guard perm="org:manage"><Alerts /></Guard>} />
        <Route path="settings/security" element={<Guard perm="org:manage"><SecuritySettings /></Guard>} />
        <Route path="schools-pipeline" element={<Guard perm="crm:read"><SchoolPipeline /></Guard>} />
        <Route path="expenses" element={<Guard perm="ops:read"><ExpensesProfit /></Guard>} />
        <Route path="branch-compare" element={<Guard perm="ops:read"><BranchCompare /></Guard>} />
        <Route path="owner" element={<OwnerToday />} />
        <Route path="franchise" element={<Guard perm="ops:read"><FranchisePage /></Guard>} />
        <Route path="bots/broadcasts" element={<Guard perm="comms:read"><Broadcasts /></Guard>} />
        <Route path="bots/sequences" element={<Guard perm="crm:read"><Sequences /></Guard>} />
        <Route path="bots/scorecard" element={<Guard perm="crm:read"><TeamScorecard /></Guard>} />
        <Route path="growth/pages" element={<Guard perm="crm:read"><LandingPages /></Guard>} />
        <Route path="growth/pages/:id" element={<Guard perm="crm:read"><LandingEditor /></Guard>} />
        <Route path="growth/campaigns" element={<Guard perm="crm:read"><CampaignResults /></Guard>} />
        <Route path="family" element={<Guard perm="attendance:read"><FamilyDesk /></Guard>} />
        <Route path="ops" element={<Guard roles={['super_admin', 'org_admin', 'branch_admin', 'accountant', 'teacher']}><Operations /></Guard>} />
        <Route path="bots/:id" element={<Guard perm="crm:read"><BotEditor /></Guard>} />
        <Route path="demo/hours" element={<Guard perm="demo:host"><DemoHours /></Guard>} />
        <Route path="demo/run/:slotId" element={<DemoRun />} />
        <Route path="demo/my" element={<Guard perm="demo:host"><DemoMy /></Guard>} />
        <Route path="payroll" element={<Guard perm="payroll:read"><Payroll /></Guard>} />
        {/* Phase 56: HRMS SJ. Paths match in any case, so os.robokalam.in/HRMS opens it too. */}
        <Route path="hrms" element={<HrmsHome />} />
        <Route path="hrms/me" element={<Guard perm="hr:self"><MyHr /></Guard>} />
        <Route path="hrms/me/attendance" element={<Guard perm="hr:self"><MyAttendance /></Guard>} />
        <Route path="hrms/me/leave" element={<Guard perm="hr:self"><MyLeave /></Guard>} />
        <Route path="hrms/me/documents" element={<Guard perm="hr:self"><MyDocuments /></Guard>} />
        <Route path="hrms/me/tasks" element={<Guard perm="hr:self"><MyTasks /></Guard>} />
        <Route path="hrms/me/payslips" element={<Guard perm="hr:self"><MyPayslips /></Guard>} />
        <Route path="hrms/me/announcements" element={<Guard perm="hr:self"><MyAnnouncements /></Guard>} />
        <Route path="hrms/recognition" element={<Guard perm="hr:self"><Recognition /></Guard>} />
        <Route path="hrms/dashboard" element={<Guard perm="hr:read"><HrDashboard /></Guard>} />
        <Route path="hrms/employees" element={<Guard perm="hr:read"><HrEmployees /></Guard>} />
        <Route path="hrms/employees/:userId" element={<Guard perm="hr:read"><HrEmployee /></Guard>} />
        <Route path="hrms/attendance" element={<Guard perm="hr:read"><HrAttendance /></Guard>} />
        <Route path="hrms/attendance-calendar" element={<Guard perm="hr:read"><HrAttendanceCalendar /></Guard>} />
        <Route path="hrms/approvals" element={<Guard perm="hr:read"><HrApprovals /></Guard>} />
        <Route path="hrms/tasks" element={<Guard perm="hr:read"><HrTasks /></Guard>} />
        <Route path="hrms/payroll" element={<PayrollGuard><HrPayroll /></PayrollGuard>} />
        <Route path="hrms/announcements" element={<Guard perm="hr:read"><HrAnnouncements /></Guard>} />
        <Route path="hrms/analytics" element={<Guard perm="hr:read"><HrAnalytics /></Guard>} />
        <Route path="hrms/settings" element={<Guard perm="hr:read"><HrSettings /></Guard>} />
        <Route path="hrms/me/claims" element={<Guard perm="hr:self"><MyClaims /></Guard>} />
        <Route path="hrms/me/letters" element={<Guard perm="hr:self"><MyLetters /></Guard>} />
        <Route path="hrms/me/reviews" element={<Guard perm="hr:self"><MyReviews /></Guard>} />
        <Route path="hrms/me/checklist" element={<Guard perm="hr:self"><MyChecklist /></Guard>} />
        <Route path="hrms/me/interviews" element={<Guard perm="hr:self"><MyInterviews /></Guard>} />
        <Route path="hrms/me/helpdesk" element={<Guard perm="hr:self"><MyHelpdesk /></Guard>} />
        <Route path="hrms/org-chart" element={<Guard perm="hr:self"><HrOrgChart /></Guard>} />
        <Route path="hrms/money" element={<Guard perm="hr:read"><HrMoney /></Guard>} />
        <Route path="hrms/hiring" element={<Guard perm="hr:read"><HrHiring /></Guard>} />
        <Route path="hrms/onboarding" element={<Guard perm="hr:read"><HrOnboarding /></Guard>} />
        <Route path="hrms/reviews" element={<Guard perm="hr:read"><HrReviews /></Guard>} />
        <Route path="hrms/training" element={<Guard perm="hr:read"><HrTraining /></Guard>} />
        <Route path="hrms/letters" element={<Guard perm="hr:read"><HrLetters /></Guard>} />
        <Route path="hrms/helpdesk" element={<Guard perm="hr:read"><HrHelpdesk /></Guard>} />
        <Route path="hrms/places" element={<Guard perm="hr:read"><HrPlaces /></Guard>} />
        <Route path="hrms/tracking" element={<Guard perm="hr:read"><HrTracking /></Guard>} />
        <Route path="hrms/beats" element={<Guard perm="hr:read"><HrBeats /></Guard>} />
        <Route path="hrms/field-setup" element={<Guard perm="hr:read"><HrFieldSetup /></Guard>} />
        <Route path="hrms/roster" element={<Guard perm="hr:read"><HrRoster /></Guard>} />
        <Route path="hrms/leave-calendar" element={<Guard perm="hr:read"><HrLeaveCalendar /></Guard>} />
        <Route path="hrms/tax" element={<Guard perm="hr:read"><HrPayExtras /></Guard>} />
        <Route path="hrms/targets" element={<Guard perm="hr:read"><HrTargets /></Guard>} />
        <Route path="hrms/surveys" element={<Guard perm="hr:read"><HrSurveys /></Guard>} />
        <Route path="hrms/people-rules" element={<Guard perm="hr:read"><HrPeopleRules /></Guard>} />
        <Route path="hrms/bank-file" element={<PayrollGuard><HrBankFile /></PayrollGuard>} />
        <Route path="hrms/statutory" element={<Guard perm="hr:read"><HrStatutory /></Guard>} />
        <Route path="hrms/12bb" element={<Guard perm="hr:read"><Hr12BB /></Guard>} />
        <Route path="hrms/timesheets" element={<Guard perm="hr:read"><HrTimesheets /></Guard>} />
        <Route path="hrms/extra-time" element={<Guard perm="hr:read"><HrExtraTime /></Guard>} />
        <Route path="hrms/approval-chains" element={<Guard perm="hr:self"><HrApprovalInbox /></Guard>} />
        <Route path="hrms/travel" element={<Guard perm="hr:read"><HrTravel /></Guard>} />
        <Route path="hrms/substitutes" element={<Guard perm="hr:read"><HrSubstitutes /></Guard>} />
        <Route path="hrms/okrs" element={<Guard perm="hr:self"><HrOkrs /></Guard>} />
        <Route path="hrms/nine-box" element={<Guard perm="hr:read"><HrNineBox /></Guard>} />
        <Route path="hrms/headcount" element={<Guard perm="hr:read"><HrHeadcount /></Guard>} />
        <Route path="hrms/skills" element={<Guard perm="hr:read"><HrSkills /></Guard>} />
        <Route path="hrms/milestones" element={<Guard perm="hr:read"><HrMilestones /></Guard>} />
        <Route path="hrms/attrition" element={<Guard perm="hr:read"><HrAttrition /></Guard>} />
        <Route path="hrms/trainer-profit" element={<PayrollGuard><HrTrainerProfit /></PayrollGuard>} />
        <Route path="hrms/me/timesheet" element={<Guard perm="hr:self"><MyTimesheet /></Guard>} />
        <Route path="hrms/me/extra-time" element={<Guard perm="hr:self"><MyExtraTime /></Guard>} />
        <Route path="hrms/me/travel" element={<Guard perm="hr:self"><MyTravel /></Guard>} />
        <Route path="hrms/me/cover" element={<Guard perm="hr:self"><MySubstitute /></Guard>} />
        <Route path="hrms/me/12bb" element={<Guard perm="hr:self"><My12BB /></Guard>} />
        <Route path="hrms/me/skills" element={<Guard perm="hr:self"><MySkills /></Guard>} />
        <Route path="hrms/me/exit-interview" element={<Guard perm="hr:self"><MyExitInterview /></Guard>} />
        <Route path="hrms/me/plan" element={<Guard perm="hr:self"><MyPlan /></Guard>} />
        <Route path="hrms/me/team" element={<Guard perm="hr:self"><MyTeam /></Guard>} />
        <Route path="hrms/me/roster" element={<Guard perm="hr:self"><MyRoster /></Guard>} />
        <Route path="hrms/me/tax" element={<Guard perm="hr:self"><MyTax /></Guard>} />
        <Route path="hrms/me/targets" element={<Guard perm="hr:self"><MyTargets /></Guard>} />
        <Route path="hrms/me/surveys" element={<Guard perm="hr:self"><MySurveys /></Guard>} />
        <Route path="hrms/me/tracking" element={<Guard perm="hr:self"><MyTracking /></Guard>} />
        <Route path="hrms/me/loans" element={<Guard perm="hr:self"><MyLoans /></Guard>} />
        <Route path="hrms/me/salary" element={<Guard perm="hr:self"><MySalary /></Guard>} />
        <Route path="hrms/me/assets" element={<Guard perm="hr:self"><MyAssets /></Guard>} />
        <Route path="hrms/me/feedback" element={<Guard perm="hr:self"><MyFeedback /></Guard>} />
        <Route path="hrms/me/exit" element={<Guard perm="hr:self"><MyExit /></Guard>} />
        <Route path="hrms/form16" element={<Guard perm="hr:read"><HrForm16 /></Guard>} />
        <Route path="hrms/loans" element={<Guard perm="hr:read"><HrLoans /></Guard>} />
        <Route path="hrms/salary-changes" element={<Guard perm="hr:read"><HrSalaryChanges /></Guard>} />
        <Route path="hrms/assets" element={<Guard perm="hr:read"><HrAssets /></Guard>} />
        <Route path="hrms/lifecycle" element={<Guard perm="hr:read"><HrLifecycle /></Guard>} />
        <Route path="hrms/pulse" element={<Guard perm="hr:read"><HrPulse /></Guard>} />
        <Route path="certificates" element={<Guard perm="cert:read"><Certificates /></Guard>} />
        <Route path="learn" element={<Learn />} />
        <Route path="learn/record" element={<LearningRecord />} />
        <Route path="learn/preview/:id" element={<Guard perm="lms:read"><PreviewCourse /></Guard>} />
        <Route path="learn/:id" element={<LearnCourse />} />
        <Route path="catalog" element={<Guard perm="lms:learn"><CourseCatalog /></Guard>} />
        <Route path="catalog/:id" element={<Guard perm="lms:learn"><CourseLanding /></Guard>} />
        <Route path="courses/team" element={<Guard perm="lms:manage"><TeamTraining /></Guard>} />
        <Route path="courses/:id" element={<Guard perm="lms:read"><CourseStudio /></Guard>} />
        <Route path="courses" element={<Guard perm="lms:read"><Courses /></Guard>} />
        <Route path="messages/:id?" element={<Guard perm="chat:use"><Messages /></Guard>} />
        <Route path="question-bank" element={<Guard perm="qbank:manage"><QuestionBank /></Guard>} />
        <Route path="timetable" element={<Timetable />} />
        <Route path="checkin/:token" element={<Guard roles={['learner']}><Checkin /></Guard>} />
        <Route path="my-certificates" element={<Guard roles={['learner', 'parent']}><MyCertificates /></Guard>} />
        <Route path="my-fees" element={<Guard roles={['learner', 'parent']}><MyFees /></Guard>} />
        <Route path="settings/branding" element={<Guard perm="org:manage"><Branding /></Guard>} />
        <Route path="settings/whatsapp-sign-in" element={<Guard perm="org:manage"><SignInSettings /></Guard>} />
        <Route path="holidays" element={<Guard perm="calendar:manage"><Holidays /></Guard>} />
        <Route path="syllabus-progress" element={<Guard perm="attendance:read"><SyllabusProgress /></Guard>} />
        <Route path="school-grades" element={<Guard perm="learner:read"><SchoolGrades /></Guard>} />
        <Route path="competitions" element={<Guard perm="events:manage"><Competitions /></Guard>} />
        <Route path="competitions/:id" element={<Guard perm="events:manage"><Competitions /></Guard>} />
        <Route path="settings/reminders" element={<Guard perm="comms:read"><Reminders /></Guard>} />
        <Route path="classroom" element={<Guard perm="classroom:read"><Classrooms /></Guard>} />
        <Route path="classroom/:batchId" element={<Guard perm="classroom:read"><Classroom /></Guard>} />
        <Route path="assignments" element={<Guard roles={['learner', 'parent']}><MyAssignments /></Guard>} />
        <Route path="achievements" element={<Guard roles={['learner', 'parent']}><Achievements /></Guard>} />
        <Route path="gamification" element={<Guard perm="gamification:award"><Gamification /></Guard>} />
        <Route path="analytics" element={<Guard perm="report:read"><Analytics /></Guard>} />
        <Route path="reports" element={<Guard perm="report:read"><Reports /></Guard>} />
        <Route path="communication" element={<Guard perm="comms:announce"><Communication /></Guard>} />
        <Route path="communication/campaigns/:id" element={<Guard perm="comms:read"><CampaignDetail /></Guard>} />
        <Route path="sales" element={<Guard perm="crm:read"><Sales /></Guard>} />
        <Route path="calls" element={<Guard perm="crm:read"><CallsPage /></Guard>} />
        <Route path="ad-autopilot" element={<Guard perm="crm:read"><AdAutopilotPage /></Guard>} />
        <Route path="ptm" element={<Guard perm="classroom:manage"><PtmPage /></Guard>} />
        <Route path="lesson-plans" element={<Guard perm="classroom:manage"><LessonPlansPage /></Guard>} />
        <Route path="term-reports" element={<Guard perm="classroom:read"><TermReportsPage /></Guard>} />
        <Route path="emi" element={<Guard perm="fee:read"><EmiPage /></Guard>} />
        <Route path="owner-alerts" element={<Guard perm="org:manage"><OwnerAlertsPage /></Guard>} />
        <Route path="crm" element={<Guard perm="crm:read"><Leads /></Guard>} />
        <Route path="crm/follow-ups" element={<Guard perm="crm:read"><FollowUps /></Guard>} />
        <Route path="settings/tags" element={<Guard perm="tag:read"><Tags /></Guard>} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="portal" element={<Guard roles={['parent', 'learner']}><Portal /></Guard>} />
        <Route path="quizzes/:id" element={<Guard perm="classroom:read"><QuizPage /></Guard>} />
        <Route path="assignments/:id" element={<Guard perm="classroom:read"><Assignment /></Guard>} />
        <Route path="teachers" element={<Guard perm="teacher:read"><Teachers /></Guard>} />
        <Route path="settings/catalog" element={<Guard perm="catalog:read"><Catalog /></Guard>} />
        <Route path="settings/users" element={<Guard perm="user:manage"><Users /></Guard>} />
        <Route path="settings/system" element={<Guard perm="system:read"><SystemStatus /></Guard>} />
        <Route path="settings/billing" element={<Guard perm="billing:read"><Billing /></Guard>} />
        <Route path="settings/audit" element={<Guard perm="audit:read"><Audit /></Guard>} />
        <Route path="organizations" element={<Guard roles={['super_admin']}><Organizations /></Guard>} />
        <Route path="platform/billing" element={<Guard roles={['super_admin']}><PlatformBilling /></Guard>} />
        <Route path="platform/health" element={<Guard roles={['super_admin']}><PlatformHealth /></Guard>} />
        <Route path="account" element={<Account />} />
        <Route path="*" element={<ErrorState error={new ApiError(404, 'NOT_FOUND', 'That page does not exist.')} />} />
      </Route>
    </Routes>
  );
}
