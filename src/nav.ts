import {
  CalendarBlankIcon,
  ChartBarIcon,
  ChatsCircleIcon,
  ClipboardTextIcon,
  ExamIcon,
  MegaphoneIcon,
  UsersThreeIcon,
} from '@phosphor-icons/react'
import type { ComponentType } from 'react'
import { CrowdmarkIcon } from './CrowdmarkIcon'
import type { View } from './data'

// Each course page, in the order the sidebar and the course home list them.
export const pages: [View, string, ComponentType<{ size?: number }>][] = [
  ['announcements', 'Announcements', MegaphoneIcon],
  ['grades', 'Grades', ChartBarIcon],
  ['crowdmark', 'Crowdmark', CrowdmarkIcon],
  ['assignments', 'Assignments', ClipboardTextIcon],
  ['quizzes', 'Quizzes', ExamIcon],
  ['discussions', 'Discussions', ChatsCircleIcon],
  ['calendar', 'Calendar', CalendarBlankIcon],
  ['people', 'Classlist', UsersThreeIcon],
]
export const pageName = (view: View) => pages.find(([v]) => v === view)?.[1] ?? view
