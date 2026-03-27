import { TopicDomainId } from "@/lib/types";

export interface NewsDomainOption {
  id: TopicDomainId;
  label: string;
  hint: string;
}

export const defaultNewsDomainId: TopicDomainId = "tech";

export const newsDomainOptions: NewsDomainOption[] = [
  {
    id: "tech",
    label: "科技",
    hint: "AI、大模型、产品、互联网、产业趋势",
  },
  {
    id: "current-affairs",
    label: "时事",
    hint: "政策、国际、经济、公共事件",
  },
  {
    id: "society",
    label: "社会",
    hint: "民生、就业、消费、医疗、法律、热点事件",
  },
  {
    id: "emotion",
    label: "情感",
    hint: "关系、心理、婚恋、相处议题",
  },
  {
    id: "family",
    label: "家庭",
    hint: "婚姻、代际、养老、家庭分工",
  },
  {
    id: "education",
    label: "教育",
    hint: "学校、考试、教师、留学、教育政策",
  },
  {
    id: "parenting",
    label: "亲子",
    hint: "育儿、母婴、家长、成长、青春期",
  },
];

export function getNewsDomainLabel(domainId: TopicDomainId) {
  return newsDomainOptions.find((item) => item.id === domainId)?.label ?? domainId;
}
