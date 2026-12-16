import {
  CalendarBlankIcon,
  ChartBarIcon,
  ChatsCircleIcon,
  ClipboardTextIcon,
  ExamIcon,
  type Icon,
  MarkerCircleIcon,
  MegaphoneIcon,
  UsersThreeIcon,
} from '@phosphor-icons/react'
import type { View } from './data'

// Each course page, in the order the sidebar and the course home list them.
export const pages: [View, string, Icon][] = [
  ['announcements', 'Announcements', MegaphoneIcon],
  ['grades', 'Grades', ChartBarIcon],
  ['crowdmark', 'Crowdmark', MarkerCircleIcon],
  ['assignments', 'Assignments', ClipboardTextIcon],
  ['quizzes', 'Quizzes', ExamIcon],
  ['discussions', 'Discussions', ChatsCircleIcon],
  ['calendar', 'Calendar', CalendarBlankIcon],
  ['people', 'Classlist', UsersThreeIcon],
]
export const pageName = (view: View) => pages.find(([v]) => v === view)?.[1] ?? view
