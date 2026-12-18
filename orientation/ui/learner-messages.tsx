import Inbox from './staff/inbox';
import Conversation from './staff/conversation';
export default function LearnerMessages({thread}:{thread:boolean}){
 return <main className="staff"><link rel="stylesheet" href="/orientation-ui/staff.css"/><nav aria-label="Messages"><a href="/orientation/start">My orientation</a><a href="/orientation/messages">Messages</a></nav>{thread?<Conversation/>:<Inbox learner/>}</main>;
}
